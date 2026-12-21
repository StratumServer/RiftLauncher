import { dialog, ipcMain } from "electron"
import fse from "fs-extra"
import { basename, dirname, join } from "node:path"
import { IPC_CHANNELS } from "../ipcChannels"
import { createModImageStorePort, createScanInstalledModsPorts, MAX_MOD_IMAGE_BYTES, pruneModIconCache } from "@src/ipc/adapters/modScan"
import { writeJsonAtomic } from "@src/ipc/atomicJsonFile"
import { collectModConfigs, MAX_MODPACK_BYTES, MAX_MODPACK_ENTRIES, maxExportableModConfigs, parseChosenConfigNames, parseModpackSettings } from "@src/ipc/handlers/modConfigs"
import type { ExportModpackConfigFailure } from "@src/ipc/handlers/modConfigs"
import { assertTrustedIpcSender } from "@src/ipc/ipcSecurity"
import { assertConfiguredInstallationPath, assertManagedModArchivePath, assertManagedPath, registerUserSelectedPaths } from "@src/ipc/pathPolicy"
import { assertAllowedDownloadUrl, assertBoolean, assertSafeFileName, assertString, isRecord } from "@src/ipc/validation"
import { requestBoundedBuffer } from "@src/ipc/network"
import { isJpegBytes, isPngBytes } from "@domain/backgrounds"
import { getErrorMessage, logMessage } from "@src/utils/logManager"
import { renameModArchiveTo, scanInstalledMods } from "@domain/mods/scanInstalled"
import { MODDB_PAGE_BODY, moddbPageStagingName, parseModArchiveFileName } from "@domain/mods/moddbPage"
import { MODS_BY_SERVER_FOLDER_NAME, scanServerMods } from "@domain/mods/serverMods"
import type { ScannedMod } from "@domain/mods/scanInstalled"
import { MAX_MODPACK_MOD_NAME_LENGTH } from "@domain/mods/importModpack"
import { emptyModProfilesDocument, MAX_MOD_PROFILES_FILE_BYTES, MOD_PROFILES_FILE_NAME, normalizeModProfilesDocument } from "@domain/mods/profiles"
import { normalizeServerBookmarks } from "@domain/servers/bookmarks"

const LOG_PREFIX = "[back] [mods] [ipc/handlers/modsHandlers.ts]"

// Narrows DOWNLOAD_URL_RULES, which already lists this host for archive downloads, to the one host
// that serves images. A logofile pointing anywhere else fails here and the row keeps its
// placeholder without a message, which is what #306 asks for. `assertAllowedDownloadUrl` already
// checks the protocol and shape and lower-cases the host, so this is an equality check.
const MOD_IMAGE_HOSTNAME = "moddbcdn.vintagestory.at"

/**
 * Finds or downloads one ModDB logo in the shared icon cache.
 *
 * The file is named by the sha256 of the URL, so a lookup answers before a socket is opened: a
 * player who has run the launcher before sees a logo it already owns even with no network. The
 * archive-icon path stays content-addressed; a logo belongs to one mod, so URL addressing costs
 * nothing there. Roughly two in five ModDB logos are JPEG, so both formats are accepted and the
 * cached file keeps the source extension for the `cachemodimg:` handler's Content-Type.
 */
async function cacheModImage(urlValue: unknown): Promise<string | undefined> {
  let staleName: string | undefined
  try {
    const url = assertAllowedDownloadUrl(urlValue)
    if (url.hostname !== MOD_IMAGE_HOSTNAME) throw new TypeError("Invalid ModDB image host")

    const images = createModImageStorePort()
    const key = url.toString()
    const cached = await images.lookup(key)
    if (cached?.fresh) return cached.name
    staleName = cached?.name

    const bytes = await requestBoundedBuffer(url, { maxBytes: MAX_MOD_IMAGE_BYTES, accept: "image/png,image/jpeg" })
    if (!isPngBytes(bytes) && !isJpegBytes(bytes)) throw new TypeError("Downloaded ModDB image is not a PNG or JPEG")
    return (await images.store(key, bytes)) ?? staleName
  } catch (err) {
    logMessage("debug", `${LOG_PREFIX} [CACHE_MOD_IMAGE] Could not cache ModDB image: ${getErrorMessage(err)}`)
    return staleName
  }
}

/**
 * Reads a modpack off disk, saying what it had to leave behind.
 *
 * Two returns because the two callers need different things. The export path writes what this
 * returns straight to a file, and a field saying "the settings in the pack I read were refused"
 * would then be written into every pack the launcher exports, which is a field no older launcher
 * knows and no player asked for. The import path needs to tell the player, so it gets the report
 * beside the manifest and the manifest alone stays clean.
 */
function parseModpackManifestWithReport(value: unknown): { manifest: ModpackManifestType; settingsRefused?: SettingsRefused } {
  if (!isRecord(value) || !Array.isArray(value.mods) || value.mods.length > MAX_MODPACK_ENTRIES) throw new TypeError("Invalid modpack file structure")

  // The same validator the Add dialog and the config normalizer run, which is the whole point:
  // one set of rules, not two that drift. Tolerant rather than strict, unlike the mod entries
  // above: a stranger's pack with one unreadable server row still imports, minus that row. The
  // field is dropped entirely when nothing survives, so an older pack round trips unchanged.
  const servers = normalizeServerBookmarks(value.servers)
  const settings = parseModpackSettings(value.settings)

  return {
    manifest: {
      name: assertString(value.name, "modpack name", 256),
      gameVersion: assertString(value.gameVersion, "modpack game version", 128),
      ...(servers.length > 0 ? { servers } : {}),
      // An empty block is no block: a pack whose settings were refused, or that never had any, is
      // written and read exactly as it was before #363.
      ...(settings.ok && Object.keys(settings.settings).length > 0 ? { settings: settings.settings } : {}),
      mods: value.mods.map((entry) => {
        if (!isRecord(entry)) throw new TypeError("Invalid modpack entry")
        const parsed = { modid: assertString(entry.modid, "mod id", 256), version: assertString(entry.version, "mod version", 128) }
        // Every pack exported before #379 carries modid and version only, so the name is read when it
        // is there and never required. A name of the wrong type is still a refusal, like every other
        // field: the manifest comes off disk and this is the only place its shape is checked.
        return entry.name === undefined ? parsed : { ...parsed, name: assertString(entry.name, "mod name", MAX_MODPACK_MOD_NAME_LENGTH) }
      })
    },
    ...(settings.ok ? {} : { settingsRefused: settings.refused })
  }
}

function parseModpackManifest(value: unknown): ModpackManifestType {
  return parseModpackManifestWithReport(value).manifest
}

/**
 * Puts a scanned mod on the wire.
 *
 * The renderer reads the icon under `_image`, its own marker for a field the
 * launcher computed rather than read out of the archive, so the domain's plain
 * `image` is renamed on the way out and left off entirely when there is none.
 */
function toWireMod(mod: ScannedMod): InstalledModType {
  const { image, ...rest } = mod
  return image === undefined ? rest : { ...rest, _image: image }
}

const MODDB_PAGE = Buffer.from(MODDB_PAGE_BODY, "ascii")

/**
 * True only for a regular file holding exactly the ModDB page. Size first, so nothing larger is read;
 * any error reads as false, so a file that cannot be checked is never offered for replacement.
 */
async function isModDbPageFile(path: string): Promise<boolean> {
  try {
    const stats = await fse.lstat(path)
    return stats.isFile() && stats.size === MODDB_PAGE.length && (await fse.readFile(path)).equals(MODDB_PAGE)
  } catch {
    return false
  }
}

/**
 * True when the file opens like a zip: a local file header, or the end record of an empty archive.
 * The swap needs it because the download check only refuses the ModDB page itself, and a 2xx error
 * body of another shape must not replace the page and be counted as a reinstall.
 */
async function startsLikeZip(path: string): Promise<boolean> {
  try {
    const file = await fse.open(path, "r")
    try {
      const head = Buffer.alloc(4)
      const { bytesRead } = await fse.read(file, head, 0, 4, 0)
      return bytesRead === 4 && head[0] === 0x50 && head[1] === 0x4b && ((head[2] === 3 && head[3] === 4) || (head[2] === 5 && head[3] === 6))
    } finally {
      await fse.close(file)
    }
  } catch {
    return false
  }
}

ipcMain.handle(IPC_CHANNELS.MODS_MANAGER.GET_INSTALLED_MODS, async (event, path: string): Promise<InstalledModsScan> => {
  assertTrustedIpcSender(event)
  // allowSymlinks: listing a Mods folder the user linked in is a read (#237).
  // The scan only ever opens the .zip files it finds, and the directory reader
  // still drops any entry that is itself a link, so nothing planted inside can
  // widen what gets opened. Deleting or replacing a mod goes through the strict
  // policy as before.
  path = await assertManagedPath(path, "mods path", { allowMissing: true, allowSymlinks: true })
  try {
    logMessage("info", `${LOG_PREFIX} [GET_INSTALLED_MODS] Looking for mods at [PATH].`)

    if (!(await fse.pathExists(path))) {
      // pathExists follows a link, so a linked Mods folder whose disk is not mounted lands here too.
      // That folder is not empty, it is out of reach, and a caller that records the folder must know.
      if (await fse.lstat(path).catch(() => false)) {
        logMessage("info", `${LOG_PREFIX} [GET_INSTALLED_MODS] That path is a link to nothing. Its mods can't be read.`)
        return { mods: [], errors: [], unreadable: true }
      }
      logMessage("info", `${LOG_PREFIX} [GET_INSTALLED_MODS] That path does not exists. 0 mods detected.`)
      return { mods: [], errors: [] }
    }

    const scan = await scanInstalledMods(createScanInstalledModsPorts(), { folder: path })

    logMessage("info", `${LOG_PREFIX} [GET_INSTALLED_MODS] Found ${scan.mods.length} mods and ${scan.errors.length} mods with errors.`)
    if (scan.errors.length > 0) logMessage("debug", `${LOG_PREFIX} [GET_INSTALLED_MODS] Found ${scan.errors.length} mods with errors: ${scan.errors.map((archive) => archive.problem).join(", ")}`)

    void pruneModIconCache()

    // An archive that is exactly the ModDB page under a name the launcher writes (#813) says which release
    // it should have been. Judged on the bytes here: the renderer is never the one to say a file is the page.
    const errors = await Promise.all(
      scan.errors.map(async ({ zipname, path: archivePath }) => {
        const moddbPage = parseModArchiveFileName(zipname)
        return moddbPage && (await isModDbPageFile(archivePath)) ? { zipname, path: archivePath, moddbPage } : { zipname, path: archivePath }
      })
    )

    return { mods: scan.mods.map(toWireMod), errors }
  } catch (err) {
    logMessage("error", `${LOG_PREFIX} [GET_INSTALLED_MODS] Error getting installed mods.`)
    logMessage("debug", `${LOG_PREFIX} [GET_INSTALLED_MODS] Error getting installed mods: ${err}`)
    return { mods: [], errors: [], unreadable: true }
  }
})

/**
 * Reads the Mods Vintage Story downloaded to play on a server, grouped by the server that sent them.
 *
 * Read only, and deliberately narrower than GET_INSTALLED_MODS: the renderer names the Installation
 * and never the folder, so the one subfolder this can ever reach is the game's own `ModsByServer`.
 * Symlinks are allowed the same way the Mods folder allows them (#237), because a linked data folder
 * is a setup the launcher already lists happily and this only ever opens the .zip files inside.
 *
 * No server name reaches the log. A private server's folder is named after its address, which can be
 * somebody's home, so what is logged is counts and nothing else.
 */
ipcMain.handle(IPC_CHANNELS.MODS_MANAGER.GET_SERVER_MODS, async (event, installationPath: string): Promise<ServerModsScan> => {
  assertTrustedIpcSender(event)
  const installation = await assertConfiguredInstallationPath(installationPath)

  try {
    const folder = await assertManagedPath(join(installation, MODS_BY_SERVER_FOLDER_NAME), "server mods path", { allowMissing: true, allowSymlinks: true })

    if (!(await fse.pathExists(folder))) {
      logMessage("info", `${LOG_PREFIX} [GET_SERVER_MODS] This installation has no server mods folder.`)
      return { groups: [] }
    }

    const scan = await scanServerMods(createScanInstalledModsPorts(), { folder })
    const scanned = scan.groups.reduce((total, group) => total + group.mods.length, 0)

    logMessage("info", `${LOG_PREFIX} [GET_SERVER_MODS] Found ${scan.groups.length} server folders and ${scanned} mods.`)

    const groups = scan.groups.map((group) => {
      const wire = { server: group.server, path: group.path, mods: group.mods.map(toWireMod), unreadable: group.unreadable, ...(group.truncated ? { truncated: true as const } : {}) }
      return group.unlistable ? { ...wire, unlistable: true as const } : wire
    })
    return scan.truncated ? { groups, truncated: true } : { groups }
  } catch (err) {
    logMessage("error", `${LOG_PREFIX} [GET_SERVER_MODS] Error getting server mods.`)
    logMessage("debug", `${LOG_PREFIX} [GET_SERVER_MODS] ${getErrorMessage(err)}`)
    return { groups: [], unreadable: true }
  }
})

ipcMain.handle(IPC_CHANNELS.MODS_MANAGER.CACHE_MOD_IMAGE, async (event, url: unknown): Promise<string | undefined> => {
  assertTrustedIpcSender(event)
  return cacheModImage(url)
})

/**
 * Turns one installed mod on or off by renaming its archive in place.
 *
 * The renderer names the file to act on and the state it wants, and nothing else. Everything about
 * the destination is derived here: the source is put through the same grade of check a deletion is,
 * bar the one exception a linked Mods folder buys it, because the name it has stops existing either
 * way, then its own file name is put through the guard
 * the scan applies to every entry it will open, and only then does the domain derive the target name
 * by adding or removing one fixed suffix. Nothing a caller sends is ever spliced into the name that
 * gets written, so the toggle cannot reach a file that a delete could not already reach.
 *
 * A name already taken stops the rename rather than overwriting: an installation holding both
 * `X.zip` and `X.zip.disabled` is a folder the player made by hand, and quietly destroying one of
 * the two is not this launcher's call to make.
 */
ipcMain.handle(IPC_CHANNELS.MODS_MANAGER.SET_MOD_ENABLED, async (event, pathValue: string, enabled: boolean): Promise<SetModEnabledResult> => {
  assertTrustedIpcSender(event)

  try {
    const wanted = assertBoolean(enabled, "mod enabled state")
    const safePath = await assertManagedModArchivePath(pathValue)
    const rename = renameModArchiveTo(assertSafeFileName(basename(safePath), "mod archive name"), wanted)

    if (!rename.ok) {
      logMessage("debug", `${LOG_PREFIX} [SET_MOD_ENABLED] Nothing to rename: ${rename.reason}.`)
      return rename.reason === "already-in-state" ? { ok: false, reason: "already-in-state" } : { ok: false, reason: "refused" }
    }

    const target = join(dirname(safePath), rename.fileName)
    // The folder is the one the source was just cleared in, and the name is derived rather than sent,
    // so what is left to check here is the grant. The walk is the source's job and it did it.
    await assertManagedPath(target, "mod archive path", { allowMissing: true, allowSymlinks: true })

    if (await fse.pathExists(target)) {
      logMessage("info", `${LOG_PREFIX} [SET_MOD_ENABLED] The other name is already taken, leaving both archives alone.`)
      return { ok: false, reason: "name-taken" }
    }

    logMessage("info", `${LOG_PREFIX} [SET_MOD_ENABLED] Renaming a mod archive to turn it ${wanted ? "on" : "off"}.`)
    // move rather than rename: it refuses an existing destination on every platform, so the check
    // above losing a race cannot end with one archive written over the other.
    await fse.move(safePath, target)

    return { ok: true, path: target }
  } catch (err) {
    logMessage("error", `${LOG_PREFIX} [SET_MOD_ENABLED] Error renaming a mod archive.`)
    logMessage("debug", `${LOG_PREFIX} [SET_MOD_ENABLED] ${getErrorMessage(err)}`)
    return { ok: false, reason: "refused" }
  }
})

/**
 * Puts a reinstalled archive in place of the ModDB page an older launcher saved as a Mod (#813).
 *
 * The renderer names the page and nothing else. The staged copy is derived from it (the same sibling
 * name the renderer downloaded to), both go through the mod archive grade a rename meets, and the page
 * is read again right before the rename: if it is no longer exactly those 12 bytes, nothing is replaced.
 * The rename replaces the destination in one step on every platform, so the folder never holds neither.
 * A disabled page comes back disabled: its own path is the destination.
 *
 * Deletes nothing: the renderer removes a staged copy that was not swapped in. A staged copy that does not open like a zip
 * (this includes the page itself) is refused. Known ceilings, not
 * engineered away: a tiny window between the last read and the rename; a player file named like the
 * staged copy is overwritten by the download; a crash between download and swap leaves the staged copy
 * behind, which neither the game nor the scan opens.
 */
ipcMain.handle(IPC_CHANNELS.MODS_MANAGER.REPLACE_MODDB_PAGE, async (event, pathValue: string): Promise<ReplaceModDbPageResult> => {
  assertTrustedIpcSender(event)

  try {
    const safePath = await assertManagedModArchivePath(pathValue)
    const name = assertSafeFileName(basename(safePath), "mod archive name")
    if (!parseModArchiveFileName(name)) return { ok: false, reason: "refused" }
    const staged = await assertManagedModArchivePath(join(dirname(safePath), moddbPageStagingName(name)))
    if (!(await startsLikeZip(staged))) return { ok: false, reason: "refused" }
    if (!(await isModDbPageFile(safePath))) return { ok: false, reason: "changed" }

    logMessage("info", `${LOG_PREFIX} [REPLACE_MODDB_PAGE] Putting a reinstalled archive in place of a ModDB page.`)
    // rename, not move: overwriting the page is the point here.
    await fse.rename(staged, safePath)
    return { ok: true }
  } catch (err) {
    logMessage("error", `${LOG_PREFIX} [REPLACE_MODDB_PAGE] Error replacing a ModDB page.`)
    logMessage("debug", `${LOG_PREFIX} [REPLACE_MODDB_PAGE] ${getErrorMessage(err)}`)
    return { ok: false, reason: "refused" }
  }
})

ipcMain.handle(
  IPC_CHANNELS.MODS_MANAGER.EXPORT_MODPACK,
  async (
    event,
    manifest: ModpackManifestType,
    installationPath: unknown,
    includeConfigs: unknown,
    configNames: unknown
  ): Promise<{ success: boolean; path?: string; reason?: ExportModpackConfigFailure | "too-large"; name?: string }> => {
    assertTrustedIpcSender(event)
    try {
      const safeManifest = parseModpackManifest(manifest)

      // The configs are read here, in the process that owns the Installation, and never asked of
      // the renderer: the same reasons the Mods list is not renderer-supplied apply, plus the fact
      // that a renderer naming which files to read is a renderer naming paths. What the renderer
      // does name is which of the files the walk found to put in the pack, and those names are
      // matched against the walk's own keys rather than resolved as paths.
      if (includeConfigs === true) {
        const chosenConfigs = parseChosenConfigNames(configNames)
        if (chosenConfigs === undefined) {
          // The picker is the only reason this can be narrow at all: the player sees a row per file
          // and ticks the ones they want in the pack. A request that says "read the configs" without
          // saying which ones carries no choice, and #363 asked for no blind sweep, so the host
          // answers the same way it answers a configNames that is not a list at all rather than
          // trusting a renderer that skipped its own picker. The renderer sends both together
          // (ExportModConfigsDialog), so nothing in the app can reach this.
          logMessage("error", `${LOG_PREFIX} [EXPORT_MODPACK] Refused: no config names were chosen.`)
          throw new TypeError("Invalid modpack export request")
        }
        const installation = await assertConfiguredInstallationPath(installationPath)
        const collected = await collectModConfigs(installation, chosenConfigs)
        if (!collected.ok) {
          logMessage("error", `${LOG_PREFIX} [EXPORT_MODPACK] Refused: ${collected.reason}.`)
          return collected.name === undefined ? { success: false, reason: collected.reason } : { success: false, reason: collected.reason, name: collected.name }
        }
        if (Object.keys(collected.settings).length > maxExportableModConfigs(safeManifest.mods.length, safeManifest.servers?.length ?? 0)) {
          logMessage("error", `${LOG_PREFIX} [EXPORT_MODPACK] Refused: too-many.`)
          return { success: false, reason: "too-many" }
        }
        // Left off rather than written empty, so a pack the player unticked every config for is the
        // same pack as one exported without the checkbox: nothing in it claims a settings block.
        if (Object.keys(collected.settings).length > 0) safeManifest.settings = collected.settings
      }

      // Before the save dialog rather than after the write, so a pack that cannot be written is
      // refused while the player is still looking at their Mods list and not at a file path.
      if (Buffer.byteLength(JSON.stringify(safeManifest, undefined, 2), "utf8") > MAX_MODPACK_BYTES) {
        logMessage("error", `${LOG_PREFIX} [EXPORT_MODPACK] Refused: too-large.`)
        return { success: false, reason: "too-large" }
      }

      logMessage("info", `${LOG_PREFIX} [EXPORT_MODPACK] Exporting a modpack with ${safeManifest.mods.length} mods and ${safeManifest.servers?.length ?? 0} servers.`)

      const result = await dialog.showSaveDialog({
        title: "Export Modpack",
        defaultPath: safeManifest.name,
        filters: [{ name: "JSON", extensions: ["json"] }]
      })

      if (result.canceled || !result.filePath) {
        logMessage("info", `${LOG_PREFIX} [EXPORT_MODPACK] Export cancelled.`)
        return { success: false }
      }

      registerUserSelectedPaths([result.filePath])
      const safeOutputPath = await assertManagedPath(result.filePath, "modpack path", { allowMissing: true })
      await writeJsonAtomic(safeOutputPath, safeManifest, { spaces: 2 })

      logMessage("info", `${LOG_PREFIX} [EXPORT_MODPACK] Modpack exported to [PATH].`)
      return { success: true, path: result.filePath }
    } catch (err) {
      logMessage("error", `${LOG_PREFIX} [EXPORT_MODPACK] Error exporting modpack.`)
      logMessage("debug", `${LOG_PREFIX} [EXPORT_MODPACK] Error exporting modpack: ${err}`)
      return { success: false }
    }
  }
)

ipcMain.handle(IPC_CHANNELS.MODS_MANAGER.IMPORT_MODPACK, async (event): Promise<{ success: boolean; manifest?: ModpackManifestType; settingsRefused?: SettingsRefused; error?: string }> => {
  assertTrustedIpcSender(event)
  try {
    logMessage("info", `${LOG_PREFIX} [IMPORT_MODPACK] Opening file dialog for modpack import.`)

    const result = await dialog.showOpenDialog({
      title: "Import Modpack",
      properties: ["openFile"],
      filters: [{ name: "JSON", extensions: ["json"] }]
    })

    if (result.canceled || result.filePaths.length === 0) {
      logMessage("info", `${LOG_PREFIX} [IMPORT_MODPACK] Import cancelled.`)
      return { success: false }
    }

    const filePath = result.filePaths[0]
    if (!filePath) {
      logMessage("info", `${LOG_PREFIX} [IMPORT_MODPACK] Import cancelled.`)
      return { success: false }
    }
    registerUserSelectedPaths([filePath])
    const safeFilePath = await assertManagedPath(filePath, "modpack path")
    if ((await fse.stat(safeFilePath)).size > MAX_MODPACK_BYTES) throw new Error("Modpack file is too large")
    const raw = await fse.readFile(safeFilePath, "utf-8")
    const parsedManifest: unknown = JSON.parse(raw)

    const { manifest, settingsRefused } = parseModpackManifestWithReport(parsedManifest)

    logMessage("info", `${LOG_PREFIX} [IMPORT_MODPACK] A modpack loaded with ${manifest.mods.length} mods and ${manifest.servers?.length ?? 0} servers.`)
    return { success: true, manifest, ...(settingsRefused ? { settingsRefused } : {}) }
  } catch (err) {
    logMessage("error", `${LOG_PREFIX} [IMPORT_MODPACK] Error importing modpack.`)
    logMessage("debug", `${LOG_PREFIX} [IMPORT_MODPACK] Error importing modpack: ${err}`)
    return { success: false, error: "Error reading modpack file." }
  }
})

/** Where one Installation's profiles file is, or the typed reason there is none to touch. */
type ModProfilesLocation = { ok: true; path: string } | { ok: false; reason: "refused" | "unreadable" }

/** The profiles file as it stands on disk. The two refusals name a file that must never be overwritten. */
type ModProfilesOnDisk = { ok: true; document: ModProfilesDocument } | { ok: false; reason: "newer-format" | "unreadable" }

/**
 * Derives the profiles file from an Installation the config names. The renderer names the
 * Installation and never the file, so neither channel can be pointed at any other file.
 *
 * The file then meets the strict grade, with no symbolic link anywhere on the way, so nothing is read
 * or written through a link (#275, #295). The Installation is granted by then, so a link is the only
 * thing that can fail that check, and it reads as a file this build cannot use.
 */
async function locateModProfiles(installationPath: unknown): Promise<ModProfilesLocation> {
  let installation: string
  try {
    installation = await assertConfiguredInstallationPath(installationPath)
  } catch {
    return { ok: false, reason: "refused" }
  }

  try {
    return { ok: true, path: await assertManagedPath(join(installation, MOD_PROFILES_FILE_NAME), "mod profiles path", { allowMissing: true }) }
  } catch {
    return { ok: false, reason: "unreadable" }
  }
}

/** Reads the file, bounded. A missing file is no profiles; anything but a regular format-1 file under the cap is refused. */
async function readModProfilesFile(filePath: string): Promise<ModProfilesOnDisk> {
  const stats = await fse.lstat(filePath).catch((err: NodeJS.ErrnoException) => err)
  if (stats instanceof Error) return stats.code === "ENOENT" ? { ok: true, document: emptyModProfilesDocument() } : { ok: false, reason: "unreadable" }
  if (!stats.isFile() || stats.size > MAX_MOD_PROFILES_FILE_BYTES) return { ok: false, reason: "unreadable" }

  try {
    const read = normalizeModProfilesDocument(JSON.parse(await fse.readFile(filePath, "utf-8")))
    return read.ok ? read : { ok: false, reason: read.problem }
  } catch {
    return { ok: false, reason: "unreadable" }
  }
}

// The log lines below carry fixed tokens and counts only. Profile names are the player's own text,
// read back off disk, and a parse error quotes the file it failed on, so neither is ever logged.

ipcMain.handle(IPC_CHANNELS.MODS_MANAGER.GET_MOD_PROFILES, async (event, installationPath: unknown): Promise<ModProfilesReadResult> => {
  assertTrustedIpcSender(event)

  const location = await locateModProfiles(installationPath)
  const read = location.ok ? await readModProfilesFile(location.path) : location
  if (!read.ok) {
    logMessage("info", `${LOG_PREFIX} [GET_MOD_PROFILES] Refused: ${read.reason}.`)
    return read
  }

  logMessage("info", `${LOG_PREFIX} [GET_MOD_PROFILES] Read ${read.document.profiles.length} profiles.`)
  return read
})

ipcMain.handle(IPC_CHANNELS.MODS_MANAGER.SAVE_MOD_PROFILES, async (event, installationPath: unknown, document: unknown): Promise<ModProfilesSaveResult> => {
  assertTrustedIpcSender(event)

  function refuse(reason: "newer-format" | "unreadable" | "invalid" | "refused"): ModProfilesSaveResult {
    logMessage("info", `${LOG_PREFIX} [SAVE_MOD_PROFILES] Refused: ${reason}.`)
    return { ok: false, reason }
  }

  const location = await locateModProfiles(installationPath)
  if (!location.ok) return refuse(location.reason)

  // The same rules a read applies decide what is written: anything but a format-1 document is
  // refused, and inside one a malformed profile or entry is dropped rather than stored. A missing
  // document is not an empty one here, so it is refused before the normalizer can read it as such.
  const cleaned = isRecord(document) ? normalizeModProfilesDocument(document) : undefined
  if (!cleaned?.ok) return refuse("invalid")
  // A read refuses a file over the cap, and never overwrites it after that. Writing one would turn
  // profiles off for good, so a document that would not fit is refused before anything is written.
  if (Buffer.byteLength(JSON.stringify(cleaned.document, undefined, 2)) > MAX_MOD_PROFILES_FILE_BYTES) return refuse("invalid")

  // What is on disk now decides whether it may be replaced at all: a file this build cannot read, or
  // one a newer build wrote, is left exactly as it is.
  const onDisk = await readModProfilesFile(location.path)
  if (!onDisk.ok) return refuse(onDisk.reason)

  try {
    await writeJsonAtomic(location.path, cleaned.document, { spaces: 2 })
  } catch {
    logMessage("error", `${LOG_PREFIX} [SAVE_MOD_PROFILES] Could not write the profiles file.`)
    return { ok: false, reason: "refused" }
  }

  logMessage("info", `${LOG_PREFIX} [SAVE_MOD_PROFILES] Saved ${cleaned.document.profiles.length} profiles.`)
  return { ok: true }
})
