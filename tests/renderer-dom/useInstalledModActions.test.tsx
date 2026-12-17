import type { ReactElement, ReactNode } from "react"
import { describe, expect, it, vi } from "vitest"
import { act, renderHook, screen, waitFor } from "@testing-library/react"

import { modWriteKey, quickInstallKey, useInstalledModActions } from "@renderer/features/mods/hooks/useInstalledModActions"
import { useInstallMod } from "@renderer/features/mods/hooks/useInstallMod"
import { useModBatchActions } from "@renderer/features/mods/hooks/useModBatchActions"
import { NotificationsProvider } from "@renderer/contexts/NotificationsContext"
import { ConfigProvider } from "@renderer/features/config/contexts/ConfigContext"
import { TaskProvider } from "@renderer/contexts/TaskManagerContext"
import NotificationsOverlay from "@renderer/components/layout/NotificationsOverlay"

import { installMockWindowApi, type WindowApiOverrides } from "./helpers/windowApi"

import "@renderer/i18n"

const ENABLED_PATH = "/games/a/Mods/alpha-1.0.0.zip"
const DISABLED_PATH = "/games/a/Mods/alpha-1.0.0.zip.disabled"

function anInstallation(overrides: Partial<InstallationType> = {}): InstallationType {
  return {
    id: "install-a",
    name: "Install A",
    icon: "icon-1",
    path: "/games/a",
    version: "1.20.0",
    gameVersionId: "gv-1",
    startParams: "",
    backupsLimit: 3,
    backupsAuto: false,
    compressionLevel: 6,
    backups: [],
    lastTimePlayed: -1,
    totalTimePlayed: 0,
    mesaGlThread: false,
    envVars: "",
    ...overrides
  }
}

/** Two copies of one modid, which is the case a guard keyed on anything but the path gets wrong. */
const enabledCopy: InstalledModType = { name: "Alpha Mod", modid: "alpha", version: "1.0.0", path: ENABLED_PATH, enabled: true }
const disabledCopy: InstalledModType = { name: "Alpha Mod", modid: "alpha", version: "1.0.0", path: DISABLED_PATH, enabled: false }

function wrapper({ children }: { children: ReactNode }): ReactElement {
  return (
    <NotificationsProvider>
      <ConfigProvider>
        <TaskProvider>
          {children}
          <NotificationsOverlay />
        </TaskProvider>
      </ConfigProvider>
    </NotificationsProvider>
  )
}

function renderActions(
  installation: InstallationType | undefined,
  refresh: () => Promise<void>,
  overrides: WindowApiOverrides = {}
): ReturnType<typeof renderHook<ReturnType<typeof useInstalledModActions>, unknown>> {
  installMockWindowApi(overrides)
  return renderHook(() => useInstalledModActions(installation, refresh), { wrapper })
}

/** Every line the renderer asked the host to log, level and text alike. */
function loggedText(): string {
  return vi
    .mocked(window.api.utils.logMessage)
    .mock.calls.map((call) => call.join(" "))
    .join("\n")
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

describe("useInstalledModActions: what reaches the log", () => {
  it("logs no path and no Mod name when a rename is refused, only the action and the refusal", async () => {
    const setModEnabled = vi.fn<BridgeAPI["modsManager"]["setModEnabled"]>(async () => ({ ok: false, reason: "name-taken" }))
    const { result } = renderActions(anInstallation(), async () => {}, { modsManager: { setModEnabled } })

    await act(() => result.current.toggleEnabled(enabledCopy))

    expect(await screen.findByText(/There is already another file where Alpha Mod would have been renamed/)).toBeTruthy()
    const logged = loggedText()
    expect(logged).toContain("Could not turn a Mod off: name-taken.")
    expect(logged).not.toContain("/games/a")
    expect(logged).not.toContain("Alpha Mod")
  })

  it("logs no path and no error text when the host fails a delete", async () => {
    const deletePath = vi.fn<BridgeAPI["pathsManager"]["deletePath"]>(async () => {
      throw new Error(`EBUSY: resource busy or locked, unlink '${ENABLED_PATH}'`)
    })
    const { result } = renderActions(anInstallation(), async () => {}, { pathsManager: { deletePath } })

    act(() => result.current.requestDelete(enabledCopy))
    await act(() => result.current.confirmDelete())

    expect(await screen.findByText("That Mod couldn't be deleted. The log has the details.")).toBeTruthy()
    expect(result.current.modToDelete).toBeNull()
    const logged = loggedText()
    expect(logged).toContain("Could not delete a Mod.")
    expect(logged).not.toContain("/games/a")
    expect(logged).not.toContain("EBUSY")
  })
})

describe("useInstalledModActions: a folder something else is writing", () => {
  const HOLDERS = [{ _backuping: true }, { _restoringBackup: true }, { _updatingMods: true }]

  it.each(HOLDERS)("refuses to rename while %o", async (holder) => {
    const setModEnabled = vi.fn<BridgeAPI["modsManager"]["setModEnabled"]>(async (path: string) => ({ ok: true, path }))
    const { result } = renderActions(anInstallation(holder), async () => {}, { modsManager: { setModEnabled } })

    await act(() => result.current.toggleEnabled(enabledCopy))

    expect(await screen.findByText("You can't enable or disable a Mod while it's in use.")).toBeTruthy()
    expect(setModEnabled).not.toHaveBeenCalled()
    expect(result.current.busyPaths).toEqual([])
  })

  it.each(HOLDERS)("refuses to delete while %o, and leaves the confirmation open", async (holder) => {
    const deletePath = vi.fn<BridgeAPI["pathsManager"]["deletePath"]>(async () => true)
    const { result } = renderActions(anInstallation(holder), async () => {}, { pathsManager: { deletePath } })

    act(() => result.current.requestDelete(enabledCopy))
    await act(() => result.current.confirmDelete())

    expect(await screen.findByText("You can't delete a Mod while it's in use.")).toBeTruthy()
    expect(deletePath).not.toHaveBeenCalled()
    expect(result.current.modToDelete).toBe(enabledCopy)
  })

  it("refuses without an Installation and touches nothing", async () => {
    const setModEnabled = vi.fn<BridgeAPI["modsManager"]["setModEnabled"]>(async (path: string) => ({ ok: true, path }))
    const { result } = renderActions(undefined, async () => {}, { modsManager: { setModEnabled } })

    await act(() => result.current.toggleEnabled(enabledCopy))

    expect(await screen.findByText("Installation not found.")).toBeTruthy()
    expect(setModEnabled).not.toHaveBeenCalled()
  })

  it("refuses to delete without an Installation and deletes nothing", async () => {
    const deletePath = vi.fn<BridgeAPI["pathsManager"]["deletePath"]>(async () => true)
    const { result } = renderActions(undefined, async () => {}, { pathsManager: { deletePath } })

    act(() => result.current.requestDelete(enabledCopy))
    await act(() => result.current.confirmDelete())

    expect(await screen.findByText("Installation not found.")).toBeTruthy()
    expect(deletePath).not.toHaveBeenCalled()
    expect(result.current.busyPaths).toEqual([])
  })
})

describe("useInstalledModActions: the busy paths", () => {
  it("holds a renamed path busy until the rescan lands, and only that copy of the modid", async () => {
    const rename = deferred<SetModEnabledResult>()
    const rescan = deferred<void>()
    const setModEnabled = vi.fn<BridgeAPI["modsManager"]["setModEnabled"]>(() => rename.promise)
    const refresh = vi.fn(() => rescan.promise)
    const { result } = renderActions(anInstallation(), refresh, { modsManager: { setModEnabled } })

    let toggled!: Promise<void>
    act(() => {
      toggled = result.current.toggleEnabled(enabledCopy)
    })

    expect(result.current.busyPaths).toEqual([ENABLED_PATH])
    expect(result.current.isBusy(ENABLED_PATH)).toBe(true)
    expect(result.current.isBusy(DISABLED_PATH)).toBe(false)

    // The other file of the same modid is its own archive, so it is not held by this call.
    act(() => {
      void result.current.toggleEnabled(disabledCopy)
    })
    expect(setModEnabled).toHaveBeenCalledTimes(2)
    expect(setModEnabled).toHaveBeenLastCalledWith(DISABLED_PATH, true)

    await act(async () => rename.resolve({ ok: true, path: `${ENABLED_PATH}.disabled` }))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    expect(result.current.isBusy(ENABLED_PATH)).toBe(true)

    await act(async () => {
      rescan.resolve()
      await toggled
    })
    expect(result.current.isBusy(ENABLED_PATH)).toBe(false)
  })

  it("releases the path when the rename call itself fails, so the row does not stay disabled", async () => {
    const setModEnabled = vi.fn<BridgeAPI["modsManager"]["setModEnabled"]>(async () => {
      throw new Error("IPC channel closed")
    })
    const { result } = renderActions(anInstallation(), async () => {}, { modsManager: { setModEnabled } })

    await act(() => result.current.toggleEnabled(enabledCopy).catch(() => {}))

    expect(setModEnabled).toHaveBeenCalledTimes(1)
    expect(result.current.busyPaths).toEqual([])
    expect(result.current.isBusy(ENABLED_PATH)).toBe(false)
  })

  it("drops a second rename of one path sent before the first has landed", async () => {
    const rename = deferred<SetModEnabledResult>()
    const setModEnabled = vi.fn<BridgeAPI["modsManager"]["setModEnabled"]>(() => rename.promise)
    const { result } = renderActions(anInstallation(), async () => {}, { modsManager: { setModEnabled } })

    act(() => {
      void result.current.toggleEnabled(enabledCopy)
      void result.current.toggleEnabled(enabledCopy)
    })

    expect(setModEnabled).toHaveBeenCalledTimes(1)
    await act(async () => rename.resolve({ ok: true, path: `${ENABLED_PATH}.disabled` }))
  })

  it("does not delete a path whose rename is still in flight", async () => {
    const rename = deferred<SetModEnabledResult>()
    const deletePath = vi.fn<BridgeAPI["pathsManager"]["deletePath"]>(async () => true)
    const { result } = renderActions(anInstallation(), async () => {}, { modsManager: { setModEnabled: vi.fn(() => rename.promise) }, pathsManager: { deletePath } })

    act(() => {
      void result.current.toggleEnabled(enabledCopy)
    })
    act(() => result.current.requestDelete(enabledCopy))
    await act(() => result.current.confirmDelete())

    expect(deletePath).not.toHaveBeenCalled()
    await act(async () => rename.resolve({ ok: true, path: `${ENABLED_PATH}.disabled` }))
  })

  it("closes the confirmation once the file is gone but holds the path until the rescan lands", async () => {
    const rescan = deferred<void>()
    const deletePath = vi.fn<BridgeAPI["pathsManager"]["deletePath"]>(async () => true)
    const { result } = renderActions(anInstallation(), () => rescan.promise, { pathsManager: { deletePath } })

    act(() => result.current.requestDelete(disabledCopy))
    let confirmed!: Promise<void>
    act(() => {
      confirmed = result.current.confirmDelete()
    })

    // The real file name, `.disabled` and all, is the one deleted.
    await waitFor(() => expect(deletePath).toHaveBeenCalledWith(DISABLED_PATH))
    await waitFor(() => expect(result.current.modToDelete).toBeNull())
    expect(result.current.isBusy(DISABLED_PATH)).toBe(true)

    await act(async () => {
      rescan.resolve()
      await confirmed
    })
    expect(result.current.isBusy(DISABLED_PATH)).toBe(false)
  })
})

describe("useInstalledModActions: identity", () => {
  it("hands back the same callbacks across renders, so a memoized row or card is not re-rendered for them", async () => {
    const rename = deferred<SetModEnabledResult>()
    installMockWindowApi({ modsManager: { setModEnabled: vi.fn(() => rename.promise) } })
    const { result, rerender } = renderHook(({ installation, refresh }: { installation: InstallationType; refresh: () => Promise<void> }) => useInstalledModActions(installation, refresh), {
      wrapper,
      initialProps: { installation: anInstallation(), refresh: async (): Promise<void> => {} }
    })
    const first = result.current

    // A new Installation object and a new refresh, the way a page re-renders after any config edit,
    // then a path going busy and a delete being asked for: none of it may re-identify a callback.
    rerender({ installation: anInstallation(), refresh: async (): Promise<void> => {} })
    act(() => {
      void result.current.toggleEnabled(enabledCopy)
    })
    act(() => result.current.requestDelete(enabledCopy))
    expect(result.current.busyPaths).toEqual([ENABLED_PATH])
    expect(result.current.modToDelete).toBe(enabledCopy)

    expect(result.current.toggleEnabled).toBe(first.toggleEnabled)
    expect(result.current.toggleSuspended).toBe(first.toggleSuspended)
    expect(result.current.requestDelete).toBe(first.requestDelete)
    expect(result.current.cancelDelete).toBe(first.cancelDelete)
    expect(result.current.confirmDelete).toBe(first.confirmDelete)
    await act(async () => rename.resolve({ ok: true, path: `${ENABLED_PATH}.disabled` }))
  })
})

describe("useInstalledModActions: update and quick install", () => {
  const HOLDERS = [{ _backuping: true }, { _restoringBackup: true }, { _updatingMods: true }]

  const alphaRelease: DownloadableModReleaseType = {
    releaseid: 1,
    mainfile: "https://mods.example/alpha-1.5.0.zip",
    filename: "alpha-1.5.0.zip",
    fileid: 1,
    downloads: 0,
    tags: ["1.20.0"],
    modidstr: "alpha",
    modversion: "1.5.0",
    created: "2026-01-01",
    changelog: ""
  }
  const alphaListing: DownloadableModOnListType = {
    modid: 7,
    assetid: 7,
    downloads: 0,
    follows: 0,
    trendingpoints: 0,
    comments: 0,
    name: "Alpha Mod",
    summary: null,
    modidstrs: ["alpha"],
    author: "Someone",
    urlalias: null,
    side: "both",
    type: "mod",
    logo: "",
    tags: [],
    lastreleased: ""
  }
  const alphaDetail = JSON.stringify({ statuscode: "200", mod: { modid: 7, name: "Alpha Mod", releases: [alphaRelease] } })

  it.each(HOLDERS)("refuses to update while %o and touches nothing", async (holder) => {
    const deletePath = vi.fn<BridgeAPI["pathsManager"]["deletePath"]>(async () => true)
    const downloadOnPath = vi.fn<BridgeAPI["pathsManager"]["downloadOnPath"]>(async () => "")
    const { result } = renderActions(anInstallation(holder), async () => {}, { pathsManager: { deletePath, downloadOnPath } })

    await act(() => result.current.updateMod(disabledCopy, alphaRelease))

    expect(await screen.findByText("You can't update a Mod while it's in use.")).toBeTruthy()
    expect(deletePath).not.toHaveBeenCalled()
    expect(downloadOnPath).not.toHaveBeenCalled()
    expect(result.current.busyPaths).toEqual([])
  })

  it("leaves the installed archive alone when the download of its update fails (#703)", async () => {
    const deletePath = vi.fn<BridgeAPI["pathsManager"]["deletePath"]>(async () => true)
    const downloadOnPath = vi.fn<BridgeAPI["pathsManager"]["downloadOnPath"]>(async () => {
      throw new Error("The transfer died.")
    })
    const { result } = renderActions(anInstallation(), async () => {}, { pathsManager: { deletePath, downloadOnPath } })

    await act(() => result.current.updateMod(disabledCopy, alphaRelease))

    expect(downloadOnPath).toHaveBeenCalledTimes(1)
    expect(deletePath).not.toHaveBeenCalled()
  })

  it("removes the old archive once the new one has landed (#703)", async () => {
    const deletePath = vi.fn<BridgeAPI["pathsManager"]["deletePath"]>(async () => true)
    const downloadOnPath = vi.fn<BridgeAPI["pathsManager"]["downloadOnPath"]>(async (_id, _url, outputPath, fileName) => `${outputPath}/${fileName}`)
    const { result } = renderActions(anInstallation(), async () => {}, { pathsManager: { deletePath, downloadOnPath } })

    await act(() => result.current.updateMod(disabledCopy, alphaRelease))

    expect(deletePath).toHaveBeenCalledWith(DISABLED_PATH)
    expect(deletePath.mock.invocationCallOrder[0]).toBeGreaterThan(downloadOnPath.mock.invocationCallOrder[0] as number)
  })

  it.each(HOLDERS)("refuses to install while %o, before asking the ModDB anything", async (holder) => {
    const queryURL = vi.fn<BridgeAPI["netManager"]["queryURL"]>(async () => alphaDetail)
    const { result } = renderActions(anInstallation(holder), async () => {}, { netManager: { queryURL } })

    let outcome: string | undefined
    await act(async () => {
      outcome = await result.current.installNewest(alphaListing)
    })

    expect(outcome).toBe("done")
    expect(await screen.findByText("You can't update a Mod while it's in use.")).toBeTruthy()
    expect(queryURL).not.toHaveBeenCalled()
  })

  it("refuses to install when the folder is taken while the release list is on its way", async () => {
    const lookup = deferred<string>()
    const downloadOnPath = vi.fn<BridgeAPI["pathsManager"]["downloadOnPath"]>(async () => "")
    installMockWindowApi({ netManager: { queryURL: vi.fn(() => lookup.promise) }, pathsManager: { downloadOnPath } })
    const { result, rerender } = renderHook(({ installation }: { installation: InstallationType }) => useInstalledModActions(installation, async () => {}), {
      wrapper,
      initialProps: { installation: anInstallation() }
    })

    let installing!: Promise<unknown>
    act(() => {
      installing = result.current.installNewest(alphaListing)
    })
    rerender({ installation: anInstallation({ _backuping: true }) })
    await act(async () => {
      lookup.resolve(alphaDetail)
      await installing
    })

    expect(downloadOnPath).not.toHaveBeenCalled()
    expect(await screen.findByText("You can't update a Mod while it's in use.")).toBeTruthy()
  })

  it("refuses to install into an Installation the player switched away from while the release list was on its way", async () => {
    const lookup = deferred<string>()
    const downloadOnPath = vi.fn<BridgeAPI["pathsManager"]["downloadOnPath"]>(async () => "")
    installMockWindowApi({ netManager: { queryURL: vi.fn(() => lookup.promise) }, pathsManager: { downloadOnPath } })
    const { result, rerender } = renderHook(({ installation }: { installation: InstallationType }) => useInstalledModActions(installation, async () => {}), {
      wrapper,
      initialProps: { installation: anInstallation() }
    })

    let installing!: Promise<unknown>
    act(() => {
      installing = result.current.installNewest(alphaListing)
    })
    // The one now selected is free, but it is not where this install writes.
    rerender({ installation: anInstallation({ id: "install-b", name: "Install B", path: "/games/b" }) })
    await act(async () => {
      lookup.resolve(alphaDetail)
      await installing
    })

    expect(downloadOnPath).not.toHaveBeenCalled()
    expect(await screen.findByText("You can't update a Mod while it's in use.")).toBeTruthy()
  })

  it("refuses to install a Mod a page since left is still updating, and installs another", async () => {
    const betaListing: DownloadableModOnListType = { ...alphaListing, modid: 8, name: "Beta Mod", modidstrs: ["beta"] }
    const betaDetail = JSON.stringify({
      statuscode: "200",
      mod: { modid: 8, name: "Beta Mod", releases: [{ ...alphaRelease, mainfile: "https://mods.example/beta-1.0.0.zip", modidstr: "beta", modversion: "1.0.0" }] }
    })
    const queryURL = vi.fn<BridgeAPI["netManager"]["queryURL"]>(async (url) => (url.endsWith("/8") ? betaDetail : alphaDetail))
    const alphaDownload = deferred<string>()
    const downloadOnPath = vi.fn<BridgeAPI["pathsManager"]["downloadOnPath"]>(async (_id, _url, outputPath, fileName) =>
      fileName.startsWith("alpha") ? alphaDownload.promise : `${outputPath}/${fileName}`
    )
    installMockWindowApi({ netManager: { queryURL }, pathsManager: { deletePath: vi.fn(async () => true), downloadOnPath } })

    const leftPage = renderHook(() => useInstalledModActions(anInstallation(), async () => {}), { wrapper })
    let updating!: Promise<void>
    act(() => {
      updating = leftPage.result.current.updateMod(disabledCopy, alphaRelease)
    })
    await waitFor(() => expect(downloadOnPath).toHaveBeenCalledTimes(1))
    leftPage.unmount()

    // A fresh page has an empty busy set of its own, and its scan finds no copy of Alpha.
    const freshPage = renderHook(() => useInstalledModActions(anInstallation(), async () => {}), { wrapper })
    expect(freshPage.result.current.isBusy(modWriteKey("install-a", "alpha"))).toBe(true)
    let outcome: string | undefined
    await act(async () => {
      outcome = await freshPage.result.current.installNewest(alphaListing)
    })
    expect(outcome).toBe("done")
    expect(queryURL).not.toHaveBeenCalled()

    await act(() => freshPage.result.current.installNewest(betaListing))
    expect(downloadOnPath).toHaveBeenCalledTimes(2)
    expect(downloadOnPath).toHaveBeenLastCalledWith(expect.any(String), "https://mods.example/beta-1.0.0.zip", "/games/a/Mods", "beta-1.0.0.zip")

    await act(async () => {
      alphaDownload.resolve("/games/a/Mods/alpha-1.5.0.zip.disabled")
      await updating
    })
    expect(freshPage.result.current.isBusy(modWriteKey("install-a", "alpha"))).toBe(false)
  })

  it("holds the listing busy from the lookup until the rescan after the download lands", async () => {
    const rescan = deferred<void>()
    const downloadOnPath = vi.fn<BridgeAPI["pathsManager"]["downloadOnPath"]>(async (_id, _url, outputPath, fileName) => `${outputPath}/${fileName}`)
    const { result } = renderActions(anInstallation(), () => rescan.promise, { netManager: { queryURL: vi.fn(async () => alphaDetail) }, pathsManager: { downloadOnPath } })

    let installing!: Promise<unknown>
    act(() => {
      installing = result.current.installNewest(alphaListing)
    })
    expect(result.current.isBusy(quickInstallKey(7))).toBe(true)

    await waitFor(() => expect(downloadOnPath).toHaveBeenCalledWith(expect.any(String), "https://mods.example/alpha-1.5.0.zip", "/games/a/Mods", "alpha-1.5.0.zip"))
    expect(result.current.isBusy(quickInstallKey(7))).toBe(true)

    await act(async () => {
      rescan.resolve()
      await installing
    })
    expect(result.current.isBusy(quickInstallKey(7))).toBe(false)
  })

  it("installs the newest release from its file id when the ModDB sends the relative mainfile it does today (#813)", async () => {
    const liveDetail = JSON.stringify({ statuscode: "200", mod: { modid: 7, name: "Alpha Mod", releases: [{ ...alphaRelease, fileid: 130071, mainfile: "/download//alpha-1.5.0.zip" }] } })
    const downloadOnPath = vi.fn<BridgeAPI["pathsManager"]["downloadOnPath"]>(async (_id, _url, outputPath, fileName) => `${outputPath}/${fileName}`)
    const { result } = renderActions(anInstallation(), async () => {}, { netManager: { queryURL: vi.fn(async () => liveDetail) }, pathsManager: { downloadOnPath } })

    await act(() => result.current.installNewest(alphaListing))

    expect(downloadOnPath).toHaveBeenCalledWith(expect.any(String), "https://mods.vintagestory.at/download?fileid=130071", "/games/a/Mods", "alpha-1.5.0.zip")
  })

  it("holds an updated path busy until the rescan after the download lands", async () => {
    const rescan = deferred<void>()
    const deletePath = vi.fn<BridgeAPI["pathsManager"]["deletePath"]>(async () => true)
    const downloadOnPath = vi.fn<BridgeAPI["pathsManager"]["downloadOnPath"]>(async (_id, _url, outputPath, fileName) => `${outputPath}/${fileName}`)
    const { result } = renderActions(anInstallation(), () => rescan.promise, { pathsManager: { deletePath, downloadOnPath } })

    let updating!: Promise<void>
    act(() => {
      updating = result.current.updateMod(disabledCopy, alphaRelease)
    })
    expect(result.current.isBusy(DISABLED_PATH)).toBe(true)

    await waitFor(() => expect(downloadOnPath).toHaveBeenCalledWith(expect.any(String), "https://mods.example/alpha-1.5.0.zip", "/games/a/Mods", "alpha-1.5.0.zip.disabled"))
    expect(deletePath).toHaveBeenCalledWith(DISABLED_PATH)
    expect(result.current.isBusy(DISABLED_PATH)).toBe(true)

    await act(async () => {
      rescan.resolve()
      await updating
    })
    expect(result.current.isBusy(DISABLED_PATH)).toBe(false)
  })

  it("logs a refused install by its reason only, never the Mod or the Installation", async () => {
    const downloadOnPath = vi.fn<BridgeAPI["pathsManager"]["downloadOnPath"]>(async () => {
      throw new Error("ECONNRESET")
    })
    const { result } = renderActions(anInstallation(), async () => {}, { pathsManager: { deletePath: vi.fn(async () => true), downloadOnPath } })

    await act(() => result.current.updateMod(enabledCopy, alphaRelease))

    // The download task logs its own transfer; these are the install hook's lines.
    const installLines = vi
      .mocked(window.api.utils.logMessage)
      .mock.calls.map((call) => call.join(" "))
      .filter((line) => line.includes("useInstallMod.ts"))
      .join("\n")
    expect(installLines).toContain("download-failed")
    expect(installLines).not.toContain("Alpha Mod")
    expect(installLines).not.toContain("Install A")
    expect(installLines).not.toContain("/games/a")
    // The download task says it failed; that is the update's one notification.
    expect(await screen.findByText(/Couldn't download Alpha Mod/)).toBeTruthy()
  })
})

/*
 * The old archive stays on disk, listed and actionable, while its replacement downloads (#703). Anything
 * that touches it then races the swap: the delete that follows the download fails on a missing path and
 * the take-back removes the archive that was just installed.
 */
describe("useInstalledModActions: the old copy while its update downloads (#703)", () => {
  const alphaRelease: DownloadableModReleaseType = {
    releaseid: 1,
    mainfile: "https://mods.example/alpha-1.5.0.zip",
    filename: "alpha-1.5.0.zip",
    fileid: 1,
    downloads: 0,
    tags: ["1.20.0"],
    modidstr: "alpha",
    modversion: "1.5.0",
    created: "2026-01-01",
    changelog: ""
  }

  /** A folder modelled as a set of paths, an update whose download is held open, and the hook acting on it. */
  function updatingFolder(): {
    files: Set<string>
    download: ReturnType<typeof deferred<void>>
    setModEnabled: ReturnType<typeof vi.fn<BridgeAPI["modsManager"]["setModEnabled"]>>
    deletePath: ReturnType<typeof vi.fn<BridgeAPI["pathsManager"]["deletePath"]>>
    downloadOnPath: ReturnType<typeof vi.fn<BridgeAPI["pathsManager"]["downloadOnPath"]>>
    overrides: WindowApiOverrides
  } {
    const files = new Set([ENABLED_PATH])
    const download = deferred<void>()
    const setModEnabled = vi.fn<BridgeAPI["modsManager"]["setModEnabled"]>(async (path: string) => {
      files.delete(path)
      files.add(`${path}.disabled`)
      return { ok: true, path: `${path}.disabled` }
    })
    const deletePath = vi.fn<BridgeAPI["pathsManager"]["deletePath"]>(async (path: string) => files.delete(path))
    const downloadOnPath = vi.fn<BridgeAPI["pathsManager"]["downloadOnPath"]>(async (_id, _url, outputPath, fileName) => {
      await download.promise
      files.add(`${outputPath}/${fileName}`)
      return `${outputPath}/${fileName}`
    })
    return { files, download, setModEnabled, deletePath, downloadOnPath, overrides: { modsManager: { setModEnabled }, pathsManager: { deletePath, downloadOnPath } } }
  }

  /**
   * An update started on a page that was then left, and a fresh page over the same folder: its busy
   * set is empty, and its scan lists the old copy like any other.
   */
  async function pageOpenedMidUpdate(folder: ReturnType<typeof updatingFolder>): Promise<{ result: ReturnType<typeof renderActions>["result"]; updating: Promise<void> }> {
    const leftPage = renderActions(anInstallation(), async () => {}, folder.overrides)
    let updating!: Promise<void>
    act(() => {
      updating = leftPage.result.current.updateMod(enabledCopy, alphaRelease)
    })
    await waitFor(() => expect(folder.downloadOnPath).toHaveBeenCalledTimes(1))
    leftPage.unmount()

    return { result: renderHook(() => useInstalledModActions(anInstallation(), async () => {}), { wrapper }).result, updating }
  }

  it("refuses to turn the old copy off while the update downloads, so the swap still finds it", async () => {
    const folder = updatingFolder()
    const { result, updating } = await pageOpenedMidUpdate(folder)

    await act(() => result.current.toggleEnabled(enabledCopy))
    expect(folder.setModEnabled).not.toHaveBeenCalled()

    await act(async () => {
      folder.download.resolve()
      await updating
    })
    expect([...folder.files]).toEqual(["/games/a/Mods/alpha-1.5.0.zip"])
    expect(screen.queryByText(/still on disk/)).toBeNull()
    expect(screen.queryByText(/Close Vintage Story/)).toBeNull()
  })

  it("refuses to delete the old copy while the update downloads, so nothing is told it was left alone when it is gone", async () => {
    const folder = updatingFolder()
    const { result, updating } = await pageOpenedMidUpdate(folder)

    act(() => result.current.requestDelete(enabledCopy))
    await act(() => result.current.confirmDelete())
    expect(folder.deletePath).not.toHaveBeenCalled()
    expect(screen.queryByText("Mod deleted successfully")).toBeNull()

    await act(async () => {
      folder.download.resolve()
      await updating
    })
    expect(folder.deletePath).toHaveBeenCalledTimes(1)
    expect([...folder.files]).toEqual(["/games/a/Mods/alpha-1.5.0.zip"])
    expect(screen.queryByText(/still on disk/)).toBeNull()
  })

  it("tells the player both versions are on disk when neither the old archive nor the take-back can be deleted", async () => {
    const deletePath = vi.fn<BridgeAPI["pathsManager"]["deletePath"]>(async () => false)
    const checkPathExists = vi.fn<BridgeAPI["pathsManager"]["checkPathExists"]>(async () => true)
    const downloadOnPath = vi.fn<BridgeAPI["pathsManager"]["downloadOnPath"]>(async (_id, _url, outputPath, fileName) => `${outputPath}/${fileName}`)
    const { result } = renderActions(anInstallation(), async () => {}, { pathsManager: { deletePath, checkPathExists, downloadOnPath } })

    await act(() => result.current.updateMod(enabledCopy, alphaRelease))

    expect(deletePath.mock.calls.map((call) => call[0])).toEqual([ENABLED_PATH, "/games/a/Mods/alpha-1.5.0.zip"])
    expect(await screen.findByText(/now holds two versions of Alpha Mod/)).toBeTruthy()
    expect(screen.queryByText(/is still on disk, so it was left alone/)).toBeNull()
    expect(loggedText()).toContain("new-version-cleanup-failed")
  })

  it("keeps the newly downloaded archive and shows downloaded when the old archive path is already gone (#735)", async () => {
    const deletePath = vi.fn<BridgeAPI["pathsManager"]["deletePath"]>(async () => false)
    const checkPathExists = vi.fn<BridgeAPI["pathsManager"]["checkPathExists"]>(async () => false)
    const downloadOnPath = vi.fn<BridgeAPI["pathsManager"]["downloadOnPath"]>(async (_id, _url, outputPath, fileName) => `${outputPath}/${fileName}`)
    const { result } = renderActions(anInstallation(), async () => {}, { pathsManager: { deletePath, checkPathExists, downloadOnPath } })

    await act(() => result.current.updateMod(enabledCopy, alphaRelease))

    expect(deletePath.mock.calls.map((call) => call[0])).toEqual([ENABLED_PATH])
    expect(checkPathExists).toHaveBeenCalledWith(ENABLED_PATH)
    expect(await screen.findByText("Downloaded Alpha Mod Mod v1.5.0 on Install A.")).toBeTruthy()
    expect(screen.queryByText(/is still on disk/)).toBeNull()
    expect(screen.queryByText(/now holds two versions/)).toBeNull()
  })

  it("lets the old copy be acted on again once the update has settled", async () => {
    const folder = updatingFolder()
    folder.download.resolve()
    const { result } = renderActions(anInstallation(), async () => {}, folder.overrides)

    await act(() => result.current.updateMod(enabledCopy, alphaRelease))
    expect(result.current.isBusy(modWriteKey("install-a", "alpha"))).toBe(false)

    const updated: InstalledModType = { ...enabledCopy, version: "1.5.0", path: "/games/a/Mods/alpha-1.5.0.zip" }
    await act(() => result.current.toggleEnabled(updated))
    expect(folder.setModEnabled).toHaveBeenCalledWith("/games/a/Mods/alpha-1.5.0.zip", false)
  })

  it("keeps a second install of the Mod out, whichever caller starts it, and loses neither version to the first", async () => {
    const folder = updatingFolder()
    installMockWindowApi(folder.overrides)
    const { result } = renderHook(() => useInstallMod(), { wrapper })
    const options = {
      installationId: "install-a",
      installationPath: "/games/a",
      outName: "Install A",
      modName: "Alpha Mod",
      release: { mainfile: alphaRelease.mainfile, modidstr: "alpha", modversion: "1.5.0" },
      existing: { path: ENABLED_PATH, version: "1.0.0" }
    }

    let first!: Promise<{ ok: boolean }>
    act(() => {
      first = result.current(options)
    })
    await waitFor(() => expect(folder.downloadOnPath).toHaveBeenCalledTimes(1))

    let second: { ok: boolean; reason?: string } | undefined
    await act(async () => {
      second = await result.current(options)
    })
    expect(second).toEqual({ ok: false, reason: "installation-busy" })
    expect(folder.downloadOnPath).toHaveBeenCalledTimes(1)

    let landed: { ok: boolean } | undefined
    await act(async () => {
      folder.download.resolve()
      landed = await first
    })
    expect(landed?.ok).toBe(true)
    expect([...folder.files]).toEqual(["/games/a/Mods/alpha-1.5.0.zip"])

    // Released at the end, so the Mod can be installed again.
    await act(async () => {
      expect((await result.current({ ...options, existing: undefined })).ok).toBe(true)
    })
  })

  it("leaves a Mod whose update is downloading out of a batch delete, keeps it checked, and removes the rest", async () => {
    const folder = updatingFolder()
    const betaCopy: InstalledModType = { name: "Beta Mod", modid: "beta", version: "1.0.0", path: "/games/a/Mods/beta-1.0.0.zip", enabled: true }
    folder.files.add(betaCopy.path)
    installMockWindowApi(folder.overrides)
    const mods = [enabledCopy, betaCopy]
    const { result } = renderHook(() => ({ actions: useInstalledModActions(anInstallation(), async () => {}), batch: useModBatchActions(anInstallation(), mods, mods, async () => {}) }), { wrapper })

    let updating!: Promise<void>
    act(() => {
      updating = result.current.actions.updateMod(enabledCopy, alphaRelease)
    })
    await waitFor(() => expect(folder.downloadOnPath).toHaveBeenCalledTimes(1))

    act(() => result.current.batch.toggleAllShown())
    await act(() => result.current.batch.remove())

    expect(folder.deletePath.mock.calls.map((call) => call[0])).toEqual([betaCopy.path])
    expect(result.current.batch.isChecked(ENABLED_PATH)).toBe(true)
    expect(result.current.batch.isChecked(betaCopy.path)).toBe(false)
    expect(await screen.findByText(/1 of 2 Mods went through/)).toBeTruthy()

    await act(async () => {
      folder.download.resolve()
      await updating
    })
    expect([...folder.files]).toEqual(["/games/a/Mods/alpha-1.5.0.zip"])
  })
})
