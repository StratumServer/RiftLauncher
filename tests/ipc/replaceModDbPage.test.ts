import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, it, vi } from "vitest"

import type { IpcMainInvokeEvent } from "electron"

import "./helpers/electronMock"
import { createTrustedEvent, createUntrustedEvent, getIpcHandler, setElectronPath, setElectronUserDataPath } from "./helpers/electronMock"

import { IPC_CHANNELS } from "@src/ipc/ipcChannels"

/**
 * What the ModDB's error page does to a Mods folder (#813), end to end through the real handlers:
 * the scan that recognises the page on its bytes, and the guarded swap that replaces it.
 *
 * Nothing is mocked except the `electron` module, so every refusal is the launcher's own policy.
 */

const PAGE = "not an image"
const REAL_BYTES = "PK\u0003\u0004 real archive bytes"

let temporaryRoot: string
let userDataFolder: string
let installationFolder: string
/** The Mods folder of an Installation the config names. */
let mods: string
let outside: string

type ScanHandler = (event: IpcMainInvokeEvent, path: string) => Promise<InstalledModsScan>
type ReplaceHandler = (event: IpcMainInvokeEvent, path: string) => Promise<ReplaceModDbPageResult>

const scan = (): ScanHandler => getIpcHandler<ScanHandler>(IPC_CHANNELS.MODS_MANAGER.GET_INSTALLED_MODS)
const replace = (): ReplaceHandler => getIpcHandler<ReplaceHandler>(IPC_CHANNELS.MODS_MANAGER.REPLACE_MODDB_PAGE)

function writeConfig(): void {
  writeFileSync(
    join(userDataFolder, "config.json"),
    JSON.stringify({
      schemaVersion: 4,
      lastUsedInstallation: null,
      defaultInstallationsFolder: join(temporaryRoot, "Installations"),
      defaultVersionsFolder: join(temporaryRoot, "Versions"),
      backupsFolder: join(temporaryRoot, "Backups"),
      window: { width: 1280, height: 720, x: 0, y: 0, maximized: false },
      accounts: [],
      activeAccountId: null,
      installations: [{ id: "main", name: "Main", path: installationFolder, version: "1.20.0" }],
      gameVersions: [],
      favMods: [],
      customIcons: []
    }),
    "utf-8"
  )
}

function seed(name: string, contents: string): string {
  const path = join(mods, name)
  writeFileSync(path, contents, "utf-8")
  return path
}

/** Every file of the Mods folder with its bytes, to prove a call touched nothing else. */
function snapshot(folder = mods): Record<string, string> {
  return Object.fromEntries(readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), "utf-8")]))
}

beforeEach(async () => {
  temporaryRoot = mkdtempSync(join(tmpdir(), "replace-moddb-page-"))
  userDataFolder = join(temporaryRoot, "userData")
  installationFolder = join(temporaryRoot, "Installations", "main")
  mods = join(installationFolder, "Mods")
  outside = join(temporaryRoot, "elsewhere")
  mkdirSync(userDataFolder, { recursive: true })
  mkdirSync(mods, { recursive: true })
  mkdirSync(outside, { recursive: true })

  setElectronUserDataPath(userDataFolder)
  setElectronPath("appData", join(temporaryRoot, "appData"))
  setElectronPath("home", temporaryRoot)
  setElectronPath("appRoot", join(temporaryRoot, "app"))

  writeConfig()

  vi.resetModules()
  await import("@src/ipc/handlers/modsHandlers")
})

afterEach(() => {
  rmSync(temporaryRoot, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe("GET_INSTALLED_MODS: recognising the ModDB page", () => {
  it("marks only an archive that is exactly the page under a name the launcher writes", async () => {
    const event = await createTrustedEvent()
    seed("carryon-2.0.0-rc.2.zip", PAGE)
    seed("darkvision-1.3.9.zip.disabled", PAGE)
    seed("alpha-1.0.zip", "not an imagf")
    seed("beta-1.0.zip", `${PAGE}\n`)
    seed("Broken.zip", PAGE)
    seed("gamma-1.0.zip", "random junk that is no archive")

    const { errors } = await scan()(event, mods)
    const byName = Object.fromEntries(errors.map((error) => [error.zipname, error]))

    assert.deepEqual(byName["carryon-2.0.0-rc.2.zip"], { zipname: "carryon-2.0.0-rc.2.zip", path: join(mods, "carryon-2.0.0-rc.2.zip"), moddbPage: { modid: "carryon", version: "2.0.0-rc.2" } })
    assert.deepEqual(byName["darkvision-1.3.9.zip.disabled"]?.moddbPage, { modid: "darkvision", version: "1.3.9" })
    // Every other unreadable archive is exactly what it was before: no field at all.
    for (const name of ["alpha-1.0.zip", "beta-1.0.zip", "Broken.zip", "gamma-1.0.zip"]) {
      assert.deepEqual(byName[name], { zipname: name, path: join(mods, name) }, name)
    }
    assert.equal(errors.length, 6)
  })
})

describe("REPLACE_MODDB_PAGE", () => {
  const NAME = "carryon-2.0.0-rc.2.zip"

  it("puts the staged archive in the page's place and touches nothing else", async () => {
    const event = await createTrustedEvent()
    const page = seed(NAME, PAGE)
    seed(`${NAME}.reinstall`, REAL_BYTES)
    seed("other-1.0.zip", "someone else")
    seed("other-2.0.zip.disabled", PAGE)
    assert.deepEqual(await replace()(event, page), { ok: true })

    // The page now holds the staged bytes, the staged name is gone, and the neighbours are untouched.
    assert.deepEqual(snapshot(), { [NAME]: REAL_BYTES, "other-1.0.zip": "someone else", "other-2.0.zip.disabled": PAGE })
  })

  it("keeps a disabled page disabled", async () => {
    const event = await createTrustedEvent()
    const page = seed(`${NAME}.disabled`, PAGE)
    seed(`${NAME}.disabled.reinstall`, REAL_BYTES)

    assert.deepEqual(await replace()(event, page), { ok: true })

    assert.deepEqual(snapshot(), { [`${NAME}.disabled`]: REAL_BYTES })
  })

  it("answers changed, and leaves everything alone, when the file is no longer the page", async () => {
    const event = await createTrustedEvent()
    const page = seed(NAME, PAGE)
    seed(`${NAME}.reinstall`, REAL_BYTES)
    writeFileSync(page, "the player put a real archive here", "utf-8")
    const before = snapshot()

    assert.deepEqual(await replace()(event, page), { ok: false, reason: "changed" })
    assert.deepEqual(snapshot(), before)
  })

  it("answers changed for a file of the page's size that is not the page", async () => {
    const event = await createTrustedEvent()
    const page = seed(NAME, "not an imagf")
    seed(`${NAME}.reinstall`, REAL_BYTES)
    const before = snapshot()

    assert.deepEqual(await replace()(event, page), { ok: false, reason: "changed" })
    assert.deepEqual(snapshot(), before)
  })

  it("refuses when there is no staged copy", async () => {
    const event = await createTrustedEvent()
    const page = seed(NAME, PAGE)

    assert.deepEqual(await replace()(event, page), { ok: false, reason: "refused" })
    assert.deepEqual(snapshot(), { [NAME]: PAGE })
  })

  it("refuses a staged copy that is not a zip, and leaves the page", async () => {
    const event = await createTrustedEvent()
    const page = seed(NAME, PAGE)
    seed(`${NAME}.reinstall`, '{"error":"rate limited"}')
    const before = snapshot()

    assert.deepEqual(await replace()(event, page), { ok: false, reason: "refused" })
    assert.deepEqual(snapshot(), before)
  })

  it("accepts the end record of an empty zip as a staged copy", async () => {
    const event = await createTrustedEvent()
    const page = seed(NAME, PAGE)
    seed(`${NAME}.reinstall`, "PK\u0005\u0006 empty")

    assert.deepEqual(await replace()(event, page), { ok: true })
  })

  it("refuses a staged copy that is itself the page", async () => {
    const event = await createTrustedEvent()
    const page = seed(NAME, PAGE)
    seed(`${NAME}.reinstall`, PAGE)
    const before = snapshot()

    assert.deepEqual(await replace()(event, page), { ok: false, reason: "refused" })
    assert.deepEqual(snapshot(), before)
  })

  it.skipIf(process.platform === "win32")("refuses a staged copy that is a symbolic link", async () => {
    const event = await createTrustedEvent()
    const page = seed(NAME, PAGE)
    writeFileSync(join(outside, "real.zip"), REAL_BYTES, "utf-8")
    symlinkSync(join(outside, "real.zip"), join(mods, `${NAME}.reinstall`))

    assert.deepEqual(await replace()(event, page), { ok: false, reason: "refused" })
    assert.equal(readFileSync(page, "utf-8"), PAGE)
    assert.equal(readFileSync(join(outside, "real.zip"), "utf-8"), REAL_BYTES)
  })

  it.skipIf(process.platform === "win32")("refuses a page that is a symbolic link, even to a file that holds the page", async () => {
    const event = await createTrustedEvent()
    writeFileSync(join(outside, "target.zip"), PAGE, "utf-8")
    symlinkSync(join(outside, "target.zip"), join(mods, NAME))
    seed(`${NAME}.reinstall`, REAL_BYTES)

    assert.deepEqual(await replace()(event, join(mods, NAME)), { ok: false, reason: "refused" })
    assert.equal(readFileSync(join(mods, `${NAME}.reinstall`), "utf-8"), REAL_BYTES)
    assert.equal(readFileSync(join(outside, "target.zip"), "utf-8"), PAGE)
  })

  it("refuses a page outside every managed folder", async () => {
    const event = await createTrustedEvent()
    writeFileSync(join(outside, NAME), PAGE, "utf-8")
    writeFileSync(join(outside, `${NAME}.reinstall`), REAL_BYTES, "utf-8")

    assert.deepEqual(await replace()(event, join(outside, NAME)), { ok: false, reason: "refused" })
    assert.deepEqual(snapshot(outside), { [NAME]: PAGE, [`${NAME}.reinstall`]: REAL_BYTES })
  })

  it("refuses a name the launcher does not write", async () => {
    const event = await createTrustedEvent()
    const page = seed("Broken.zip", PAGE)
    seed("Broken.zip.reinstall", REAL_BYTES)
    const before = snapshot()

    assert.deepEqual(await replace()(event, page), { ok: false, reason: "refused" })
    assert.deepEqual(snapshot(), before)
  })

  it("rejects an untrusted sender and touches nothing", async () => {
    const page = seed(NAME, PAGE)
    seed(`${NAME}.reinstall`, REAL_BYTES)
    const before = snapshot()

    await assert.rejects(() => replace()(createUntrustedEvent(), page), /Unauthorized IPC sender/)
    assert.deepEqual(snapshot(), before)
  })
})
