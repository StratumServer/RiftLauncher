declare global {
  type BasicConfigType = {
    /** Schema of the stored config, an integer counting schemas. Never the app version. See src/domain/config/migrations.ts. */
    schemaVersion: number
    lastUsedInstallation: string | null
    defaultInstallationsFolder: string
    defaultVersionsFolder: string
    backupsFolder: string
    favMods: number[]
    /**
     * Modids (the string id a Mod declares, not the ModDB numeric one) the player has held back:
     * Update All leaves them alone until the suspension is lifted, one row at a time.
     *
     * Known limit: launcher-wide, not per installation. Same shape as favMods, and a modid held at an
     * older version in one Installation is normally held in every other. Move it onto the
     * Installation if someone actually needs the two to disagree.
     */
    suspendedModUpdates: string[]
    /**
     * Which background the launcher paints: `default` for the bundled scene, `custom` for the
     * player's own picture, or a catalog id off the repository's `backgrounds` branch. See
     * src/domain/backgrounds.ts.
     */
    background: string
    /**
     * Which preset paints `--color-vsl`, the brand accent read through `text-vsl`, `bg-vsl`,
     * `border-vsl` and `outline-vsl`: a listed preset id, or the shipped default for anything
     * else, missing included. See src/domain/accentColors.ts.
     */
    accentColor: string
    /**
     * What the player answered when asked whether the launcher could fetch its own ModDB listing
     * entry so that entry's download counter registers this version: which answer and how long it
     * lasts, the launcher version it was given under, and the versions already counted. Spelled out
     * here rather than imported because this file declares globals; it is
     * `ModDbVisibilityState` in src/domain/moddbVisibility.ts, which owns every rule about it.
     *
     * Replaces the single `moddbVisibilityAnswer` string of #219, which the config normalizer still
     * reads under its old name and migrates.
     */
    moddbVisibility: {
      policy: "ask" | "once" | "always" | "never"
      answeredVersion: string
      countedVersions: string[]
    }
    /** Whether the player has independently opted into ModDB suggestions for the Mods browser. */
    modSuggestionsConsent: boolean | null
    /** Listing ids dismissed from the suggestions row, bounded and retained once recorded. */
    dismissedModSuggestions: number[]
    /** Whether the opt-in card or the suggestions row is folded down to its title line. Independent of `modSuggestionsConsent`. */
    modSuggestionsFolded: boolean
    /**
     * Whether update checks offer prerelease builds: `true` for yes, `false` for no, and `null`
     * while nobody has said, which leaves the running version deciding the way electron-updater
     * does on its own. See src/domain/appUpdate/betaUpdates.ts.
     */
    receiveBetaUpdates: boolean | null
    /**
     * Whether the launcher reads memory and CPU off the game process while it runs, and keeps the
     * last sessions per Installation. On unless the player turns it off. Nothing measured here
     * leaves the machine. See src/domain/sessions/sampling.ts.
     */
    measurePlaySessions: boolean
    /**
     * Whether the launcher may keep a session on a machine with no system keyring, where the only
     * store left seals it with a key that ships in the binary and so is readable by any program
     * running as the player. Off unless the player turns it on, and read at startup rather than on
     * change, since Chromium picks its password store before any config read. See
     * src/domain/account/sessionStorage.ts.
     */
    allowBasicSessionStore: boolean
    /**
     * The version the "what's new" dialog last showed notes up to, empty for a fresh install or
     * a config written before this field existed. Compared against the running version by
     * useWhatsNew.ts to decide whether there is anything left to show. See
     * src/domain/appUpdate/whatsNew.ts.
     */
    lastSeenChangelogVersion: string
    _notifiedModUpdatesInstallations?: string[]
    /**
     * Bumped by every background selection so a re-pick of the same id still repaints. The custom
     * slot keeps one stable file name, so without this the CSS URL would not change and the
     * renderer would keep showing the picture that name used to hold. Session-only, like
     * `_notifiedModUpdatesInstallations`: normalizeConfig never writes it back out.
     */
    _backgroundRevision?: number
  }

  type WindowType = {
    width: number
    height: number
    x: number
    y: number
    maximized: boolean
  }

  type AccountPublicType = {
    email: string
    playerName: string
    playerUid: string
    /**
     * Null for an account with no entitlements (a live `gamelogin` response
     * answers `entitlements: null` for one), not just absent or unusable. The
     * game's own client sets `ClientSettings.Entitlements` straight from the
     * response, so null is a value it already handles, not a launcher-only
     * concept. See src/domain/account/credentials.ts.
     */
    playerEntitlements: string | null
    hostGameServer: boolean
    /**
     * Set only on an account whose session is held in the main process because there was no
     * keyring to write it to (#481). Absent on every other account, so an ordinary record is
     * byte for byte what earlier builds wrote. The next startup drops the accounts carrying it:
     * their secrets died with the process, and an account that cannot launch and says nothing
     * about why is worse than no account at all. See src/config/configManager.ts.
     */
    sessionOnly?: true
  }

  // Renderer-visible account data. Session credentials are main-process only.
  type AccountType = AccountPublicType

  /**
   * LOGIN's verdict once the domain's own verdict (src/domain/account/login.ts
   * LoginVerdict) has been mapped onto the wire.
   *
   * `unexpected-response` is honesty, not a stand-in for bad credentials: the
   * service claimed success but the launcher could not read the body it sent
   * back, so the player's password was never actually rejected. Collapsing
   * that case into `invalid-credentials` is exactly the bug this type exists
   * to make impossible again.
   *
   * `session-store-unreadable` is the same kind of honesty for a different
   * failure: the credentials were accepted, but the local secret store could
   * not be read or safely rebuilt, so nothing was saved. `storeRebuilt` on
   * `success` is not a status of its own on purpose: the login still
   * succeeded, and a separate status would make every `status === "success"`
   * check silently drop the account. It flags that the store had to be
   * rebuilt around this one login, so a previously unreadable file's other
   * saved accounts are gone and will need to log in again.
   *
   * `network-unreachable`, `certificate-error`, `service-error` and
   * `account-restricted` name the request itself failing, which used to
   * throw and collapse into one generic toast no matter the cause (issue
   * #481). They carry `loginFailureFamily`'s classification of whatever
   * `src/ipc/handlers/loginFailureReason.ts` named the error, so the
   * renderer can say which of them it was without the raw error message
   * ever crossing the IPC boundary. A cause that classifier does not
   * recognise still throws the generic failure, unchanged.
   *
   * `no-keyring` is the same mechanism for the one failure that is neither
   * the network nor the service: this machine has no system keyring, so
   * there is nowhere safe to keep a session. It is what a Debian KDE player
   * with no wallet actually hit, while the generic connection sentence sent
   * them looking at a firewall that was never involved. The ordinary path for
   * it is now a success carrying `sessionInMemoryOnly`, since the credentials
   * were accepted and only the saving failed; the status is what is left for a
   * keyring failure reaching the handler's catch some other way.
   *
   * `sessionInMemoryOnly` flags exactly that success: the player is logged in
   * and can play, the secrets are held in the main process and were never
   * written, and quitting ends the session. Not a status of its own, for the
   * same reason `storeRebuilt` is not: the login succeeded, and a separate
   * status would have every `status === "success"` check drop the account.
   */
  type AccountLoginResult =
    | { status: "success"; account: AccountPublicType; storeRebuilt?: boolean; sessionInMemoryOnly?: boolean; sessionKeyringSealed?: boolean }
    | {
        status:
          | "invalid-credentials"
          | "requires-two-factor"
          | "wrong-two-factor"
          | "unexpected-response"
          | "session-store-unreadable"
          | "network-unreachable"
          | "certificate-error"
          | "service-error"
          | "account-restricted"
          | "no-keyring"
        account?: undefined
      }

  /**
   * A fork of Vintage Story that named itself when the launcher probed it.
   *
   * The ambient name the preload bridge and the renderer reach the domain's own
   * declaration under, so the token and the rule behind it are written once: see
   * GameBuildVariant in src/domain/versions/detect.ts, and toWireBuildVariant in
   * src/ipc/validation.ts for what holds the wire value to it.
   */
  type GameBuildVariantType = import("./domain/versions/detect").GameBuildVariant

  type GameVersionType = {
    /** Stable technical identity; independent from the displayed label and version number. */
    id: string
    version: string
    label: string
    path: string
    /**
     * The fork this build was patched into, when it is one. Absent means vanilla,
     * so no config written before this field existed needs migrating.
     *
     * Written by the install flow from what the launcher's own probe read back off
     * the patched folder (#457), never from anything the renderer decided, and
     * validated by `toWireBuildVariant` on the way in.
     */
    variant?: GameBuildVariantType
    /** Registered from a folder the launcher did not install, so removing it must only unregister it. */
    linked?: boolean
    /**
     * The launcher registered this row before its install ran and has not seen it finish. It is
     * the one install flag that is written to config.json (`_installing` is not), so a row that
     * still carries it when the launcher starts is an install that was cut off: the folder may
     * be empty, partial or half copied.
     */
    incomplete?: boolean
    _installing?: boolean
    _deleting?: boolean
    _playing?: boolean
  }

  type BackupType = {
    id: string
    date: number
    path: string
    _deleting?: boolean
    _restoring?: boolean
  }

  type WorldBackupType = BackupType & {
    worldName: string
    _deleting?: boolean
    _restoring?: boolean
  }

  type WorldType = {
    name: string
    size: number
    lastModified: number
    isDefault: boolean
    backupCount: number
  }

  type WorldListResult = { ok: true; worlds: WorldType[] } | { ok: false; reason: string }
  type WorldBackupResult = { ok: true; backup: WorldBackupType; deletedBackupIds?: string[] } | { ok: false; reason: string }
  type WorldOperationResult = { ok: true } | { ok: false; reason: string }
  type WorldTransferResult = { ok: true; targetWorldName: string; warning?: "different-version" } | { ok: false; reason: string }

  /**
   * One server an Installation can join straight from the launcher (#460).
   *
   * `host` is stored without brackets, whatever the player typed, so there is one form to compare
   * and one place (`joinTargetUrl`) that puts the brackets back for an IPv6 literal. `lastLaunched`
   * is -1 until the launcher has spawned the game with this bookmark's connect argument, and says
   * exactly that and no more: the launcher never learns whether the connection itself succeeded.
   * See src/domain/servers/bookmarks.ts.
   */
  type ServerBookmarkType = {
    id: string
    name: string
    host: string
    port: number
    lastLaunched: number
  }

  type InstallationType = {
    id: string
    name: string
    icon: string
    path: string
    version: string
    /** Stable id of the selected game version, or null when the catalog entry is gone. */
    gameVersionId: string | null
    startParams: string
    backupsLimit: number
    backupsAuto: boolean
    compressionLevel: number
    backups: BackupType[]
    worldBackups?: WorldBackupType[]
    lastTimePlayed: number
    totalTimePlayed: number
    mesaGlThread: boolean
    envVars: string
    /** Optional Linux command that receives the game command as its arguments. */
    launchWrapper?: string
    /**
     * Servers saved for this Installation, absent rather than empty when there are none: the field
     * is additive, so an older build drops it and re-saves without it and both directions still
     * read clean. Same trick `launchWrapper` uses, and the reason this needed no schema bump.
     */
    servers?: ServerBookmarkType[]
    _modsCount?: number
    _playing?: boolean
    _backuping?: boolean
    _restoringBackup?: boolean
    _updatingMods?: boolean
    _worldsCount?: number
  }

  type ConfigType = BasicConfigType & {
    window: WindowType
    /**
     * Every saved account, public half only. Keyed by `playerUid` (no separate
     * `id` field: two identifiers that must always agree is a bug waiting to
     * happen, and `playerUid` is already what clientSettings.ts trusts as an
     * account's identity). The encrypted store holds the matching secrets
     * under the same key. Deduplicated and capped by normalizeConfig.
     */
    accounts: AccountPublicType[]
    /**
     * `playerUid` of the account the next game launch writes into
     * `clientsettings.json`, or null when none is saved. normalizeConfig
     * guarantees this either names an entry in `accounts` or is null, so
     * every reader can look it up with a plain `find` and no fallback branch.
     */
    activeAccountId: string | null
    installations: InstallationType[]
    gameVersions: GameVersionType[]
    customIcons: IconType[]
  }

  type InstalledModType = {
    name: string
    modid: string
    version: string
    path: string
    /**
     * False when the archive is renamed out of the game's way, so Vintage Story
     * never loads it. The folder is the only record of this: nothing about a
     * disabled mod is written to the config.
     */
    enabled: boolean
    description?: string
    side?: string
    authors?: string[]
    contributors?: string[]
    type?: string
    /**
     * Mod ids this Mod declares it needs, each mapped to the lowest version that satisfies it, as
     * the archive's own modinfo.json wrote them. Bounded and NUL checked by parseModInfo in the
     * main process, where the file is read. `"*"` and `""` both mean any version.
     */
    dependencies?: Record<string, string>
    _image?: string
    _mod?: DownloadableModType
    _updatableTo?: string
    _lastVersion?: string
  }

  /**
   * `moddbPage` is set only for an archive the host read as exactly the ModDB page (#813) under a name
   * `<modid>-<version>.zip[.disabled]`: the release Reinstall fetches again.
   */
  type ErrorInstalledModType = { zipname: string; path: string; moddbPage?: { modid: string; version: string } }

  /**
   * GET_INSTALLED_MODS' answer. `unreadable` is a Mods folder that is there but could not be listed
   * (a link whose target is gone, a read error): its empty lists say nothing about what it holds.
   */
  type InstalledModsScan = { mods: InstalledModType[]; errors: ErrorInstalledModType[]; unreadable?: true }

  /**
   * One server's downloaded Mods. `server` is the folder's name, which is whatever the server calls
   * itself: untrusted text, escaped and truncated on screen, never logged and never joined into a
   * path by the renderer. `path` is the folder the host built and the only thing a removal echoes
   * back. `unreadable` counts the archives that would not read; none of them is named, because
   * nothing here acts on one archive. `unlistable` is the server's folder itself refusing to open,
   * which leaves the other two saying nothing about what it holds.
   */
  type ServerModGroupType = { server: string; path: string; mods: InstalledModType[]; unreadable: number; truncated?: true; unlistable?: true }

  /**
   * GET_SERVER_MODS' answer. `truncated` means there is more under ModsByServer than came back, a
   * cap having bitten. `unreadable` is the folder itself failing, the way InstalledModsScan uses it.
   */
  type ServerModsScan = { groups: ServerModGroupType[]; truncated?: true; unreadable?: true }

  type DownloadableModOnListType = {
    modid: number
    assetid: number
    downloads: number
    follows: number
    trendingpoints: number
    comments: number
    name: string
    summary: string | null
    modidstrs: string[]
    author: string
    urlalias: string | null
    side: string
    type: string
    logo: string
    tags: string[]
    lastreleased: string
  }

  type DownloadableModType = {
    modid: number
    assetid: number
    name: string
    /** Optional, like the four below: readModDetail drops each one that arrives with the wrong type. */
    text?: string
    author?: string
    urlalias: string | null
    homepageurl: string | null
    sourcecodeurl: string | null
    downloads?: number
    follows?: number
    trendingpoints: number
    comments: number
    side?: string
    logofile?: string
    createdat: string
    tags: string[]
    releases: DownloadableModReleaseType[]
  }

  type DownloadableModReleaseType = {
    releaseid: number
    mainfile: string
    filename: string
    fileid: number
    downloads: number
    tags: string[]
    modidstr: string
    modversion: string
    created: string
    changelog: string
  }

  /** One platform's build as the version catalog serves it: the URL and the real file name. */
  type DownloadableGameVersionBuildType = {
    url: string
    fileName: string
  }

  type DownloadableGameVersionTypeType = {
    version: string
    type: "stable" | "rc" | "pre"
    windows: DownloadableGameVersionBuildType
    linux: DownloadableGameVersionBuildType
    mac: DownloadableGameVersionBuildType
  }

  type DownloadableModAuthorType = {
    userid: string
    name: string
  }

  type DownloadableModGameVersionType = {
    tagid: string
    name: string
    color: string
  }

  type DownloadableModTagType = {
    tagid: number
    name: string
    color: string
  }

  type IconType = {
    id: string
    name: string
    icon: string
    custom?: boolean
  }

  /** One scene as the `backgrounds` branch manifest lists it. `file` and the optional hash are full-size; `thumbnail` is optional. */
  type BackgroundType = {
    id: string
    name: string
    file: string
    thumbnail?: string
    sha256?: string
  }

  type ModpackModEntryType = {
    modid: string
    version: string
    /**
     * Display name read off the installed mod's modinfo.json when the pack was
     * exported. Absent from every pack exported before #379, so no reader may
     * require it.
     */
    name?: string
  }

  /**
   * One mod config as a modpack carries it: the file's exact text, and a digest over those exact
   * bytes re-encoded UTF-8.
   *
   * The text is what the game reads, so it travels verbatim rather than re-serialised: Vintage Story
   * takes JSON5 in its config files, which `JSON.parse` rejects outright. The digest is the industry
   * answer to a file list inside a manifest (Gentoo GLEP 74, the OCI image spec, SBOMs all pair a
   * size with a checksum), and it is here for one narrow job: a pack is a file people edit, and a
   * hand-edited `text` whose digest no longer matches is refused per file instead of written over a
   * config somebody tuned. The digest does NOT make the channel trustworthy against a hostile
   * renderer: it can send any pair it likes. What stops a renderer from reaching a path it should
   * not is that no key it sends is ever joined to anything unchecked.
   */
  type ModConfigEntry = {
    sha256: string
    text: string
  }

  /**
   * Why a modpack's settings block was dropped whole, and which key did it. A pack whose settings
   * cannot be used is still a good pack: the mods are what most people import a modpack for.
   */
  type SettingsRefused = {
    reason: "bad-key" | "bad-value" | "too-many"
    name?: string
  }

  type ModpackManifestType = {
    name: string
    gameVersion: string
    mods: ModpackModEntryType[]
    /**
     * The servers the exporting player chose to hand over, absent from every pack that carries
     * none and from every pack written before #460, so no reader may require it. Optional is
     * load-bearing here for the same reason it is on `ModpackModEntryType.name`.
     *
     * Written only when the exporter ticked the box: the default is off, because a modpack is a
     * file people pass around and a default that discloses an address is the wrong default.
     */
    servers?: ServerBookmarkType[]
    /**
     * The mod configs the exporting player chose to hand over, keyed by path relative to the
     * Installation's own `ModConfig` folder with `/` between directories, and absent from every
     * pack written before #363 and from every export whose player did not tick the box. The default
     * is off for the same reason it is off on `servers`: a modpack is a file people pass around, and
     * a config is the one part of an Installation that is the player's own work.
     */
    settings?: Record<string, ModConfigEntry>
  }

  type ModChangeSummaryEntry = {
    name: string
    modid: string
    fromVersion: string | null
    toVersion: string | null
    assetid?: number
    alreadyPresent?: boolean
    /** True when the old and the new archive are both in the Mods folder and the player has to remove one. */
    bothVersions?: boolean
  }

  /**
   * Why EXECUTE_GAME never started the game. Every value here is a refusal a
   * player can reach through normal use, not an attack: those are still
   * thrown (see assertTrustedIpcSender, validateGameVersion,
   * validateGameInstallation, assertManagedPath in src/ipc), which rejects the
   * invoke() promise instead of resolving with a reason.
   *
   * - `unsupported-platform` / `no-executable`: {@link BuildGameLaunchPlanFailure}.
   * - `session-write-failed`: the account session could not be written into
   *   the installation's clientsettings.json (an unwritable file).
   * - `client-settings-unreadable`: the installation's clientsettings.json is
   *   there and holds nothing the launcher can read, and it could not be moved
   *   aside either (#691). Its own reason because logging in again cannot fix
   *   it and renaming the file can, which is what the notice says. A file that
   *   could be moved aside is not a refusal: the launch goes ahead and the
   *   result carries {@link GameExecutionResult}'s `settingsSetAside`, whatever
   *   becomes of the launch after that.
   * - `launch-failed`: the executable failed its last check before spawning,
   *   or the spawn itself failed.
   * - `invalid-request`: the installation's own start environment variables
   *   could not be parsed. Reachable by typing garbage into an installation's
   *   settings, not by an attacker on the IPC channel.
   * - `missing-dotnet`: the .NET host refused to run the game because no
   *   installed runtime matched the version the build asks for. The only
   *   reason drawn from the game's own output, and a fixed token: what the
   *   host printed (the version, the paths) never leaves the verbose log.
   */
  type GameExecutionFailureReason =
    | "unsupported-platform"
    | "no-executable"
    | "session-write-failed"
    | "client-settings-unreadable"
    | "launch-failed"
    | "invalid-request"
    | "installation-busy"
    | "missing-dotnet"

  /**
   * EXECUTE_GAME's verdict.
   *
   * `ok: true` resolves once the game exits, however long the play session
   * takes and whatever exit code it leaves with: a non-zero exit code is not
   * read as a launch failure, since Vintage Story exits non-zero often enough
   * that treating it as one would blame a player for closing their own game.
   * `ok: false` means the game never ran at all.
   *
   * `settingsSetAside` is the bare name of the copy of an unreadable
   * clientsettings.json that this launch moved aside before it did anything
   * else (#691), in the Installation's own folder, so the player can be told
   * their game settings were reset and where the old file went. Absent for
   * every launch that set nothing aside. It rides on every answer a launch can
   * give once the move has happened, a failure as much as an exit: the file is
   * in the folder either way, and its generated name is only known here.
   */
  type GameExecutionResult = { ok: true; exitCode: number | null; settingsSetAside?: string } | { ok: false; reason: GameExecutionFailureReason; settingsSetAside?: string }

  /** The session report as the domain builds it. Declared by reference so the shape has one home (src/domain/gameLogs/report.ts). */
  type SessionReportType = import("@domain/gameLogs/report").SessionReport

  /**
   * GET_GAME_LOG_REPORT's answer.
   *
   * `no-logs` is the ordinary case for an Installation nobody has played yet, and the page says so
   * in place. `refused` means the path was not an Installation the config names, `unreadable` that
   * the files are there but could not be read.
   */
  type GameLogReportResult = { ok: true; report: SessionReportType } | { ok: false; reason: "no-logs" | "refused" | "unreadable" }

  /**
   * Why RUN_INSTALLER never finished, narrowed to what the handler can
   * actually tell apart today (see src/ipc/handlers/pathsHandlers.ts and its
   * installerTimeoutOutcome.ts helpers). The extraction-vs-spawn mechanics
   * behind RUN_INSTALLER stay internal: both count as `ok` when they land the
   * game, and these reasons only describe how it failed.
   *
   * - `not-windows`: the host is not Windows, so RUN_INSTALLER never runs the
   *   installer at all.
   * - `installer-missing`: the installer file at the given path does not
   *   exist.
   * - `installer-timed-out`: the fallback spawn ran past its bound and had
   *   its process tree killed. Only that direct-spawn path tracks this; a
   *   payload-extraction attempt that runs long resolves `installer-failed`
   *   instead, indistinguishable from any other extraction failure.
   * - `installer-failed`: payload extraction failed outright, or the
   *   fallback spawn errored on launch, exited non-zero, or could not be
   *   started.
   */
  type InstallerRunFailureReason = "installer-failed" | "installer-timed-out" | "not-windows" | "installer-missing"

  /** RUN_INSTALLER's verdict. `ok: false` means nothing was installed. */
  type InstallerRunResult = { ok: true } | { ok: false; reason: InstallerRunFailureReason }

  type EnsurePathExistsFailureReason = "unauthorized-path" | "failed"

  /** ENSURE_PATH_EXISTS' verdict. `ok: false` means the folder does not exist and was not created. */
  type EnsurePathExistsResult = { ok: true } | { ok: false; reason: EnsurePathExistsFailureReason }

  /**
   * Why SAVE_CONFIG refused to persist the config it was handed. The
   * renderer sends the whole config on every change; a persistent refusal
   * here used to be invisible, silently discarding every setting,
   * installation and backup record the player touched afterward.
   *
   * - `invalid-payload`: the argument was not even an object. Not reachable
   *   from the launcher's own UI, which always sends the config it holds in
   *   state; a defensive check against a malformed IPC call.
   * - `unauthorized-path`: `unauthorizedConfigPaths` refused because the
   *   incoming config points at a folder outside the paths the launcher
   *   already manages, and the player has not approved it either. The most
   *   likely real-world cause: a folder picked, then used after its ten
   *   minutes of approval ran out. The refused paths come back in
   *   `refusedPaths`, so the renderer can drop those entries instead of
   *   sending them again with every later save.
   * - `write-failed`: `saveConfig` queued the write and it threw (the
   *   temp-file write or the rename onto `config.json` failed), which
   *   `saveConfig` catches and reports as `false`. Disk full, permissions,
   *   or something else holding the file.
   * - `session-read-only`: `saveConfig` refused to write at all, because
   *   `config.json` could not be safely read or preserved earlier this
   *   session (see `configManager.ts`'s `configWriteSuppressed`). Nothing is
   *   wrong with this particular save; every save this session is refused
   *   the same way, on purpose, to avoid overwriting a file this process
   *   never actually saw.
   */
  type SaveConfigFailureReason = "invalid-payload" | "unauthorized-path" | "write-failed" | "session-read-only"

  /** SAVE_CONFIG's verdict. `ok: false` means nothing was written to disk. */
  type SaveConfigResult = { ok: true } | { ok: false; reason: SaveConfigFailureReason; refusedPaths?: string[] }

  type ConfigRecoveryUnreadableCause = "invalid-json" | "not-an-object"

  /**
   * What `getConfig` found on the read that mattered, pulled once by the renderer through
   * GET_CONFIG_RECOVERY_NOTICE (#554). Three shapes:
   *
   * - `kind: "unreadable"`: `config.json` parsed to bad JSON, or to valid JSON that is not an
   *   object. `cause` distinguishes invalid JSON from valid JSON with an unexpected top-level
   *   value, so the notice can describe what happened accurately. `restored` says whether a
   *   pre-migration backup was usable, or the launcher fell back to defaults. `preserved`/`copyName`
   *   say whether a copy of the unreadable file could be kept aside: when it could not, `getConfig`
   *   runs the recovered config in memory only, for this session, and never wrote it over the
   *   original file, so `copyName` is null and there is nothing to point the player at.
   * - `kind: "read-failed"`: the file itself could not even be opened (permissions, a Windows
   *   sharing lock). Nothing says the document inside is corrupt, so there is nothing to preserve
   *   and no copy name to give: this session simply runs on defaults, in memory only.
   * - `kind: "import-failed"`: the first-run copy of VS Launcher's data failed (#708). The launcher
   *   started on an empty profile and leaves a marker so the next start tries the import again.
   */
  type ConfigRecoveryNotice =
    | { kind: "unreadable"; restored: boolean; preserved: boolean; copyName: string | null; cause: ConfigRecoveryUnreadableCause }
    | { kind: "read-failed" }
    | { kind: "import-failed" }

  /**
   * Why COPY_TO_ICONS refused to put a picked file in the Icons folder. Every
   * gate there used to answer a bare `{ status: false }` and write nothing to
   * the log, so eight different refusals reached the player as one sentence
   * that named none of them (#202).
   *
   * - `unsupported-format`: the picked file is not a PNG. The extension is
   *   matched case-insensitively, so `.PNG` is a png like any other, and the
   *   first eight bytes have to be the PNG signature too, so a file renamed to
   *   `.png` is refused the same way the background flow refuses a `.jpg` that
   *   is not a JPEG (#211).
   * - `source-unavailable`: the path policy refused the picked file, or it is
   *   gone, or a folder on the way to it is a symbolic link, or the path is
   *   not a plain file (a folder, a FIFO, a device). Nothing was read.
   * - `too-large`: the file is past MAX_CUSTOM_ICON_BYTES. Its own reason
   *   rather than `unsupported-format`, since a PNG the player has to shrink
   *   is not the same problem as a file that was never a PNG (#215).
   * - `copy-failed`: the file was readable and the write still failed. A
   *   folder or a symlink already sitting on the destination name, no
   *   permission to read the source, a full disk.
   */
  type CustomIconCopyFailureReason = "unsupported-format" | "source-unavailable" | "too-large" | "copy-failed"

  /** COPY_TO_ICONS' verdict. `status: false` means nothing was written to the Icons folder. */
  type CustomIconCopyResult = { status: true; file: string } | { status: false; reason: CustomIconCopyFailureReason }

  /**
   * Why SET_MOD_ENABLED left the Mods folder as it found it (#287).
   *
   * - `already-in-state`: the archive is already on, or already off, whichever
   *   was asked for. Reachable from a row the player is looking at while
   *   something else renames the file underneath it.
   * - `name-taken`: the name on the other side of the toggle is a file that
   *   already exists, so the rename would have destroyed it. Both archives are
   *   left alone and the player is told, since only they know which of the two
   *   they meant to keep.
   * - `refused`: everything else, and all of it is a refusal rather than a
   *   mishap: an unmanaged path, a symbolic link, a name the scan itself would
   *   not open, a file that is not a mod archive, or a host that would not
   *   rename it.
   */
  type SetModEnabledFailureReason = "already-in-state" | "name-taken" | "refused"

  /** SET_MOD_ENABLED's verdict, carrying the archive's new path when it moved. */
  type SetModEnabledResult = { ok: true; path: string } | { ok: false; reason: SetModEnabledFailureReason }

  /** REPLACE_MODDB_PAGE's verdict. `changed`: the file is no longer exactly the page. `refused`: anything else (path, name, staged copy, host). */
  type ReplaceModDbPageResult = { ok: true } | { ok: false; reason: "changed" | "refused" }

  /** One Mod a profile turns on: its modid, and the archive's name when it is on (it ends in .zip). */
  type ModProfileEntry = { modid: string; file: string }

  /** A named set of the Mods that are on in one Installation (#287). */
  type ModProfile = { id: string; name: string; mods: ModProfileEntry[] }

  /**
   * The profiles file at an Installation's root (src/domain/mods/profiles.ts). The active profile is
   * whatever the Mods folder holds, so its stored set is only refreshed when the player leaves it.
   */
  type ModProfilesDocument = { format: 1; activeProfileId: string | null; profiles: ModProfile[] }

  /**
   * GET_MOD_PROFILES' verdict. `newer-format` and `unreadable` name a file this build must never
   * overwrite; `refused` is a path that is not a configured Installation.
   */
  type ModProfilesReadResult = { ok: true; document: ModProfilesDocument } | { ok: false; reason: "newer-format" | "unreadable" | "refused" }

  /** One file in an Installation's `ModConfig` folder, as the import dialog needs to see it. */
  type ModConfigListingEntry = {
    /** Path relative to the folder, `/` between directories, the same shape a pack's keys use. */
    name: string
    bytes: number
  }

  /**
   * What an Installation already has in its `ModConfig` folder, or the one reason there is nothing
   * to list. `bytes` is the size on THIS Installation's disk, which is not the size the pack's own
   * entry claims: the digest is what says whether the two hold the same bytes, and a size cannot.
   *
   * `linked` names the links the folder holds, whether they point at a file or at a folder. The
   * names have the shape of `configs` (relative, `/` between directories) but not its `.json` rule:
   * a link to a folder is called what the folder is. The launcher never writes through a link, so an
   * apply refuses a config at one of these names and any config below one. They are kept out of
   * `configs`, which the export builds its rows from and can only carry what it reads, and they are
   * names and nothing else: no link was read or followed to where it points.
   *
   * `unreadable` names entries whose names on disk are not valid UTF-8. They are kept out of
   * `configs` because invalid UTF-8 filenames cannot travel in a JSON modpack, but they are reported
   * by name so the export picker can show disabled rows instead of failing the whole export.
   *
   * - `playing`: the game owns the folder. Vintage Story documents its configs as human-editable
   *   "only while the game is not running", so this is the game's rule, not the launcher's.
   */
  type ModConfigsReadResult = { ok: true; configs: ModConfigListingEntry[]; linked: string[]; unreadable?: string[] } | { ok: false; reason: "playing" | "mod-config-unreadable" }

  /** Why one file of an apply did not land. Every value names a step that refused it, never a guess. */
  type ApplyFailureReason = "copy-failed" | "not-landed" | "digest-mismatch" | "write-failed"

  /**
   * Why an export was refused before a single byte was written.
   *
   * One name for the whole union, spelled once here because it crosses the bridge in three files
   * (the preload's own signature, its declaration and the renderer adapter) and a reason added to
   * one copy of a union is a reason the other two refuse to compare against.
   *
   * - `playing` is an Installation whose game is running when the export tries to read its configs.
   * - `too-large` is the pack's own byte ceiling. `unreadable-config` and `too-many` describe the
   *   folder as a whole.
   * - `not-utf8`, `bad-name`, `hidden-character`, and `collides` name the file a pack cannot carry:
   *   its bytes are not text, its name is unusable on Windows, it contains hidden Unicode, or it
   *   collides with another name on a case-insensitive file system.
   */
  type ExportModpackRefusal = "playing" | "unreadable-config" | "not-utf8" | "bad-name" | "hidden-character" | "collides" | "too-many" | "too-large"

  /**
   * What one apply did, file by file.
   *
   * `kind` is main's own answer, computed while writing, so the summary the player reads cannot be
   * a dialog's guess made before anything happened. `skipped` names files the pack's bytes already
   * matched, which are neither written nor backed up: a copy of them would leave the newest
   * recovery folder holding the pack's own bytes.
   */
  type ApplyModConfigsResult =
    | {
        ok: true
        /** The folder the displaced files were copied into, for the reveal button to open. */
        backupFolder: string
        applied: { name: string; kind: "new" | "replace" }[]
        skipped: string[]
        failed: { name: string; reason: ApplyFailureReason }[]
      }
    | {
        ok: false
        /**
         * - `no-backups-folder`: no backup location is configured, so nothing displaced would have
         *   anywhere to be put back to.
         * - `insufficient-space`: the destination cannot hold both the backups and the new files.
         * - `mod-config-unreadable`: something is at the `ModConfig` path that is not a folder, so
         *   `ensureDir` would fail later with an ENOTDIR that says nothing about what to do.
         */
        reason: "playing" | "busy" | "no-backups-folder" | "insufficient-space" | "mod-config-unreadable"
      }

  /** SAVE_MOD_PROFILES' verdict. `invalid` is a document that is not a format-1 profiles document. */
  type ModProfilesSaveResult = { ok: true } | { ok: false; reason: "newer-format" | "unreadable" | "invalid" | "refused" }

  /**
   * One reading of the game process while it ran: milliseconds since the session started, resident
   * memory in bytes, and the CPU share since the previous reading where the host can answer it
   * (Linux today, see src/ipc/adapters/processSampler.ts).
   */
  type PlaySample = { t: number; rssBytes: number; cpuPercent?: number }

  /**
   * One recorded play session (#461). `partial` means the launcher lost track of the process part
   * way through, which is what a launch wrapper that forks looks like from here: the series stops
   * but the game did not.
   */
  type PlaySession = { id: string; startedAt: number; endedAt: number; intervalMs: number; partial: boolean; samples: PlaySample[] }

  /**
   * The sessions file for one Installation, under the launcher's own user data folder. Newest
   * session first. See src/domain/sessions/sampling.ts.
   */
  type PlaySessionsDocument = { format: 1; sessions: PlaySession[] }

  /**
   * GET_PLAY_SESSIONS' verdict. `newer-format` and `unreadable` name a file this build must leave
   * alone; `refused` is an installation id the path policy would not build a file name from.
   */
  type PlaySessionsReadResult = { ok: true; sessions: PlaySession[] } | { ok: false; reason: "newer-format" | "unreadable" | "refused" }

  /**
   * ENSURE_BACKGROUND's verdict for one catalog scene.
   *
   * Three outcomes, not two, because the two callers need different halves of the answer. The
   * picker only needs the file to be on disk under this id, which `current` and `refreshed` both
   * say. The repaint fires on `refreshed` alone, since that is the one case where new bytes
   * replaced the file the running session already read.
   *
   * - `refreshed`: the handler downloaded the scene and wrote it into the cache.
   * - `current`: the cached file already matches the manifest hash, so the handler requested
   *   nothing.
   * - `failed`: the handler wrote nothing. The request was refused, the bytes were not a JPEG,
   *   the bytes did not match the manifest hash, the arguments were malformed, or something that
   *   is not a plain file is sitting on the cache name. A stale file may survive under the id and
   *   the handler does not vouch for it.
   */
  type EnsureBackgroundResult = "refreshed" | "current" | "failed"

  /**
   * One GitHub release, trimmed to the fields FETCH_RELEASE_NOTES validates out of the API
   * response. See src/domain/appUpdate/whatsNew.ts, which is the only place `body` is ever turned
   * into anything shown on screen.
   */
  type WhatsNewReleaseInfo = {
    tag: string
    name: string
    body: string
    prerelease: boolean
    draft: boolean
    publishedAt: string
  }

  /**
   * Why FETCH_RELEASE_NOTES could not answer with releases: `offline` for anything that never got
   * a response (no connection, a timeout, a connection reset), `bad-response` for a response that
   * came back but was not a usable release list (a non-2xx status other than the rate limit
   * below, or a body that failed to parse), `too-large` for a response over the byte cap, and
   * `rate-limited` for GitHub's own 403 with `x-ratelimit-remaining: 0`. See
   * src/ipc/handlers/netHandlers.ts.
   */
  type FetchReleaseNotesFailureReason = "offline" | "bad-response" | "too-large" | "rate-limited"

  type FetchReleaseNotesResult = { ok: true; releases: WhatsNewReleaseInfo[] } | { ok: false; reason: FetchReleaseNotesFailureReason }

  /** The two answers that fetch something. `ModDbVisibilityConsent` in src/domain/moddbVisibility.ts. */
  type ModDbVisibilityConsentValue = "once" | "always"

  /**
   * How a COUNT_MODDB_DOWNLOAD call ended: `counted` for a request the counting endpoint answered,
   * `no-entry` for a listing with no entry named for the running version yet, `unreachable` for a
   * listing that could not be read or a request that never landed, `not-allowed` for a call that
   * owed the listing nothing (already counted, already attempted this launch, or an answer that
   * says no), and `not-saved` for an answer the config refused, where nothing was requested
   * either. See src/ipc/handlers/netHandlers.ts.
   */
  type ModDbCountReason = "counted" | "no-entry" | "unreachable" | "not-allowed" | "not-saved"

  /** The outcome, plus the stored state the main process wrote, for the renderer to mirror. */
  type ModDbCountResult = { reason: ModDbCountReason; visibility: ConfigType["moddbVisibility"] }

  /**
   * Optimum's published overlay, trimmed to what the renderer decides with.
   *
   * The file list, the per-target donors and the archive hash stay in the main
   * process: the renderer never verifies anything, it only asks whether Optimum
   * can be offered for a version and, when the player says yes, starts the
   * download at an address the main process built out of checked fields.
   */
  type OptimumManifestInfo = {
    optimumVersion: string
    /** Game versions this overlay was published for. The gate is entirely the launcher's; the CLI never enforces it. */
    supportedGameVersions: string[]
    /** Where the overlay archive is fetched from. */
    downloadUrl: string
    /** Folder the archive is downloaded into: the cache root, not the folder it is later staged into. */
    downloadFolder: string
    /** Name the archive is saved under, which is also the stem of the folder inside it. */
    archiveFileName: string
  }

  /**
   * Why no Optimum is offered this session.
   *
   * - `unreachable`: the manifest could not be reached because of a transport
   *   or server failure.
   * - `not-published`: the release has no manifest asset for this platform.
   * - `unreadable`: it arrived and is not a manifest this build can act on.
   * - `unsupported-system`: it describes an overlay for another platform. Today
   *   that is every machine without a published overlay for its runtime ID.
   */
  type OptimumManifestFailureReason = "unreachable" | "not-published" | "unreadable" | "unsupported-system"

  type OptimumManifestResult = { ok: true; manifest: OptimumManifestInfo } | { ok: false; reason: OptimumManifestFailureReason }

  /**
   * Why a patch or a restore did not happen.
   *
   * The first ten are Optimum's own wire tokens, the next four are the ones the
   * runner owns (src/domain/optimum/ndjson.ts documents both sets), and the last
   * three belong to the launcher's side of the flow:
   *
   * - `manifest-unavailable`: no manifest was read this session, so there is
   *   nothing to verify the overlay against.
   * - `overlay-unverified`: the archive or one of the files staged out of it did
   *   not match the hash the manifest published. Nothing was run.
   * - `backup-missing`: the folder carries no `.optimum/vanilla/` to restore the
   *   assemblies from.
   * - `restore-failed`: the copies back were refused by the file system.
   * - `build-changed`: Add or Update Optimum found a `.optimum/vanilla/` that
   *   holds an older build than the folder (it was updated in place), so
   *   nothing was patched.
   * - `build-unrecognized`: Remove Optimum found assemblies it can account for
   *   next to ones it cannot (a patched file beside a newer original, or a file
   *   that is not a managed image), so nothing was copied back.
   *
   * Nothing here is ever text the CLI wrote: its `message` and `detail` fields
   * carry absolute paths and are dropped where its output is read.
   */
  type OptimumPatchFailureReason =
    | "bad-input"
    | "unsupported-version"
    | "patch-conflict"
    | "decompile-failed"
    | "assemble-failed"
    | "verification-failed"
    | "output-exists"
    | "source-unavailable"
    | "cancelled"
    | "engine-internal"
    | "no-result"
    | "timed-out"
    | "runtime-missing"
    | "output-unverified"
    | "missing-assembly"
    | "manifest-unavailable"
    | "overlay-unverified"
    | "backup-missing"
    | "restore-failed"
    | "build-changed"
    | "build-unrecognized"

  /**
   * `rolledBack` says the folder was put back to its vanilla assemblies out of
   * the patch's own backup after the run failed. It is the difference between a
   * build that is simply unpatched and one holding two overlay versions at
   * once, and it is what the sentence the player reads is chosen on.
   *
   * `buildUpdated` on a successful restore says the game had been updated in place
   * since Optimum was added: its assemblies were already original, so none were
   * copied and only Optimum's leftovers were removed.
   */
  type OptimumPatchResult = { ok: true; buildUpdated?: boolean } | { ok: false; reason: OptimumPatchFailureReason; rolledBack?: boolean; missingAssembly?: string }

  declare module "*.png" {
    const value: string
    export default value
  }

  declare module "*.jpg" {
    const value: string
    export default value
  }
}

export {}
