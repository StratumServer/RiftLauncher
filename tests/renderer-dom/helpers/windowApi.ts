import { vi } from "vitest"

/**
 * A window.api mock for mounting real components under jsdom.
 *
 * Every method is typed against the preload's BridgeAPI (src/preload/preload.d.ts)
 * so a signature change there breaks this file, not a test silently drifting out
 * of sync with the real bridge.
 *
 * Reads (getConfig, checkPathExists, getInstalledMods, ...) default to boring,
 * safe values so a component can mount without a test having to think about
 * every channel it happens to call. Actions that would do something if they
 * were real (delete, move, download, extract, login, ...) default to a
 * rejection naming the call: mounting a component should never look like it
 * silently deleted a file or logged someone in. Override the specific method
 * on the object this factory returns for whatever the test actually exercises.
 */

export type MockedBridgeAPI = { [K in keyof BridgeAPI]: { [M in keyof BridgeAPI[K]]: BridgeAPI[K][M] } }
export type WindowApiOverrides = { [K in keyof BridgeAPI]?: Partial<BridgeAPI[K]> }

function notMocked(channel: string): () => Promise<never> {
  return () => Promise.reject(new Error(`window.api.${channel} was called without a mock override in this test.`))
}

function noopUnsubscribe(): Unsubscribe {
  return () => {}
}

/** A ConfigType with every field present and empty/zeroed, ready to spread overrides onto. */
type MockGameVersion = Pick<GameVersionType, "version" | "path"> & Partial<GameVersionType>
type MockConfigOverrides = Omit<Partial<ConfigType>, "gameVersions"> & { gameVersions?: MockGameVersion[] }

export function createMockConfig(overrides: MockConfigOverrides = {}): ConfigType {
  const gameVersions = overrides.gameVersions?.map((gameVersion, index) => ({
    id: gameVersion.id ?? `gv-${index + 1}`,
    label: gameVersion.label ?? gameVersion.version,
    ...gameVersion
  }))

  return {
    schemaVersion: 1,
    lastUsedInstallation: null,
    defaultInstallationsFolder: "",
    defaultVersionsFolder: "",
    backupsFolder: "",
    window: { width: 1280, height: 720, x: 0, y: 0, maximized: false },
    accounts: [],
    activeAccountId: null,
    installations: [],
    favMods: [],
    suspendedModUpdates: [],
    background: "default",
    accentColor: "amber",
    moddbVisibility: { policy: "ask", answeredVersion: "", countedVersions: [] },
    modSuggestionsConsent: null,
    dismissedModSuggestions: [],
    modSuggestionsFolded: false,
    receiveBetaUpdates: null,
    measurePlaySessions: true,
    allowBasicSessionStore: false,
    lastSeenChangelogVersion: "",
    customIcons: [],
    ...overrides,
    gameVersions: gameVersions ?? []
  }
}

/**
 * Builds a fresh `window.api` mock. Every leaf is a `vi.fn`, so
 * `vi.mocked(api.configManager.saveConfig).mockResolvedValueOnce(...)` and
 * friends work directly on the returned object.
 *
 * `overrides` replaces individual methods per namespace; it does not need to
 * supply a whole namespace.
 */
export function createMockWindowApi(overrides: WindowApiOverrides = {}): MockedBridgeAPI {
  const base: MockedBridgeAPI = {
    utils: {
      getAppVersion: vi.fn(async () => "0.0.0"),
      getOs: vi.fn(async () => "linux" as NodeJS.Platform),
      logMessage: vi.fn(),
      setPreventAppClose: vi.fn(),
      openOnBrowser: vi.fn(),
      copyToClipboard: vi.fn(async () => true),
      selectFolderDialog: vi.fn(async () => []),
      onPreventedAppClose: vi.fn(noopUnsubscribe)
    },
    appUpdater: {
      onUpdateAvailable: vi.fn(noopUnsubscribe),
      onUpdateDownloadProgress: vi.fn(noopUnsubscribe),
      onUpdateError: vi.fn(noopUnsubscribe),
      onUpdateDownloaded: vi.fn(noopUnsubscribe),
      downloadUpdate: vi.fn(),
      updateAndRestart: vi.fn()
    },
    configManager: {
      getConfig: vi.fn(async () => createMockConfig()),
      saveConfig: vi.fn(async () => ({ ok: true }) as SaveConfigResult),
      getConfigRecoveryNotice: vi.fn(async () => null as ConfigRecoveryNotice | null)
    },
    modsManager: {
      getInstalledMods: vi.fn(async () => ({ mods: [], errors: [] })),
      getServerMods: vi.fn(async () => ({ groups: [] })),
      setModEnabled: vi.fn(notMocked("modsManager.setModEnabled")),
      replaceModDbPage: vi.fn(notMocked("modsManager.replaceModDbPage")),
      cacheModImage: vi.fn(async () => undefined),
      exportModpack: vi.fn(notMocked("modsManager.exportModpack")),
      importModpack: vi.fn(notMocked("modsManager.importModpack")),
      clearModIconMemoryCache: vi.fn(),
      getModProfiles: vi.fn(async () => ({ ok: true as const, document: { format: 1 as const, activeProfileId: null, profiles: [] } })),
      getModConfigs: vi.fn(notMocked("modsManager.getModConfigs")),
      applyModConfigs: vi.fn(notMocked("modsManager.applyModConfigs")),
      saveModProfiles: vi.fn(notMocked("modsManager.saveModProfiles"))
    },
    pathsManager: {
      getCurrentUserDataPath: vi.fn(async () => "/mock/userdata"),
      formatPath: vi.fn(async (parts: string[]) => parts.join("/")),
      removeFileFromPath: vi.fn(async (path: string) => path),
      deletePath: vi.fn(notMocked("pathsManager.deletePath")),
      movePath: vi.fn(notMocked("pathsManager.movePath")),
      checkPathEmpty: vi.fn(async () => true),
      checkPathExists: vi.fn(async () => false),
      ensurePathExists: vi.fn(async (): Promise<EnsurePathExistsResult> => ({ ok: true })),
      openPathOnFileExplorer: vi.fn(async () => {}),
      downloadOnPath: vi.fn(notMocked("pathsManager.downloadOnPath")),
      extractOnPath: vi.fn(notMocked("pathsManager.extractOnPath")),
      runInstaller: vi.fn(notMocked("pathsManager.runInstaller")),
      compressOnPath: vi.fn(notMocked("pathsManager.compressOnPath")),
      onDownloadProgress: vi.fn(noopUnsubscribe),
      onExtractProgress: vi.fn(noopUnsubscribe),
      onCompressProgress: vi.fn(noopUnsubscribe),
      changePerms: vi.fn(notMocked("pathsManager.changePerms")),
      copyToIcons: vi.fn(notMocked("pathsManager.copyToIcons"))
    },
    gameManager: {
      executeGame: vi.fn(notMocked("gameManager.executeGame")),
      lookForAGameVersion: vi.fn(async () => ({ exists: false as const })),
      getPlaySessions: vi.fn(async () => ({ ok: true as const, sessions: [] })),
      forgetPlaySessions: vi.fn(notMocked("gameManager.forgetPlaySessions")),
      getGameLogReport: vi.fn(async () => ({ ok: false as const, reason: "no-logs" as const }))
    },
    optimumManager: {
      // No Optimum unless a test says otherwise: a page that mounts without
      // thinking about forks must render the way it does for a player whose
      // machine Optimum publishes nothing for.
      getManifest: vi.fn(async () => ({ ok: false as const, reason: "unsupported-system" as const })),
      applyOverlay: vi.fn(notMocked("optimumManager.applyOverlay")),
      restoreVanilla: vi.fn(notMocked("optimumManager.restoreVanilla")),
      onPatchProgress: vi.fn(noopUnsubscribe)
    },
    netManager: {
      queryURL: vi.fn(notMocked("netManager.queryURL")),
      countModDbDownload: vi.fn(notMocked("netManager.countModDbDownload")),
      fetchReleaseNotes: vi.fn(async () => ({ ok: true, releases: [] }) as FetchReleaseNotesResult)
    },
    backgroundsManager: {
      ensureBackground: vi.fn(notMocked("backgroundsManager.ensureBackground")),
      copyCustomBackground: vi.fn(notMocked("backgroundsManager.copyCustomBackground"))
    },
    accountManager: {
      login: vi.fn(notMocked("accountManager.login")),
      removeAccount: vi.fn(notMocked("accountManager.removeAccount"))
    },
    installationActivity: {
      acquireLease: vi.fn(async () => ({ ok: true as const })),
      releaseLease: vi.fn(async () => undefined)
    },
    worldsManager: {
      list: vi.fn(async () => ({ ok: true as const, worlds: [] })),
      backup: vi.fn(notMocked("worldsManager.backup")),
      restore: vi.fn(notMocked("worldsManager.restore")),
      delete: vi.fn(notMocked("worldsManager.delete")),
      deleteBackup: vi.fn(notMocked("worldsManager.deleteBackup")),
      transfer: vi.fn(notMocked("worldsManager.transfer"))
    }
  }

  for (const namespace of Object.keys(overrides) as (keyof BridgeAPI)[]) {
    Object.assign(base[namespace], overrides[namespace])
  }

  return base
}

/** Installs a fresh mock on `window.api` and returns it. Call again per test to reset. */
export function installMockWindowApi(overrides: WindowApiOverrides = {}): MockedBridgeAPI {
  const api = createMockWindowApi(overrides)
  Object.defineProperty(window, "api", { value: api, writable: true, configurable: true })
  return api
}
