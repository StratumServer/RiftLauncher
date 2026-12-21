import { describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { createMockConfig, installMockWindowApi } from "./helpers/windowApi"
import { mountManageMods } from "./helpers/mountManageMods"

const MODS = "/games/a/Mods"
const CARRYON = "carryon-2.0.0-rc.2.zip"
const DARKVISION = "darkvision-1.3.9.zip"
const CARRYON_RC2_URL = "https://mods.vintagestory.at/download/2/CarryOn-rc2.zip"
const DARKVISION_URL = "https://mods.vintagestory.at/download/3/Darkvision.zip"

function anInstallation(): InstallationType {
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
    envVars: ""
  }
}

function aReadableMod(modid: string, version: string): InstalledModType {
  return { name: modid, modid, version, path: `${MODS}/${modid}-${version}.zip`, enabled: true }
}

function aPage(zipname: string, modid: string, version: string): ErrorInstalledModType {
  return { zipname, path: `${MODS}/${zipname}`, moddbPage: { modid, version } }
}

function aDetail(modid: number, modidstr: string, releases: { modversion: string; mainfile: string }[]): string {
  return JSON.stringify({
    statuscode: "200",
    mod: {
      modid,
      assetid: modid + 100,
      name: modidstr,
      releases: releases.map((release, index) => ({
        releaseid: modid * 10 + index,
        fileid: modid * 10 + index,
        filename: "x.zip",
        downloads: 0,
        tags: [],
        modidstr,
        created: "",
        changelog: "",
        ...release
      }))
    }
  })
}

interface Harness {
  api: ReturnType<typeof installMockWindowApi>
  scans: ReturnType<typeof vi.fn>
  deletePath: ReturnType<typeof vi.fn>
}

interface Options {
  errors: ErrorInstalledModType[]
  /** Readable Mods already in the folder. */
  mods?: InstalledModType[]
  installation?: Partial<InstallationType>
  /** Replaces the ModDB answer for every detail lookup. */
  queryURL?: (url: string) => Promise<string>
  details?: Record<string, string>
  downloadOnPath?: BridgeAPI["pathsManager"]["downloadOnPath"]
  replaceModDbPage?: BridgeAPI["modsManager"]["replaceModDbPage"]
}

const DEFAULT_DETAILS: Record<string, string> = {
  carryon: aDetail(1, "carryon", [
    { modversion: "2.0.0-rc.3", mainfile: "https://mods.vintagestory.at/download/1/CarryOn-rc3.zip" },
    { modversion: "2.0.0-rc.2", mainfile: CARRYON_RC2_URL }
  ]),
  darkvision: aDetail(2, "darkvision", [{ modversion: "1.3.9", mainfile: DARKVISION_URL }])
}

/** Mounts Manage Mods over a folder holding the given unreadable archives. A swap that succeeds takes its entry out of the next scan. */
function render(options: Options): Harness {
  const errors = [...options.errors]
  const getInstalledMods = vi.fn(async () => ({ mods: [...(options.mods ?? [])], errors: [...errors] }))
  const deletePath = vi.fn(async () => true)
  const details = options.details ?? DEFAULT_DETAILS
  const replaceModDbPage =
    options.replaceModDbPage ??
    vi.fn(async (path: string) => {
      const index = errors.findIndex((error) => error.path === path)
      if (index >= 0) errors.splice(index, 1)
      return { ok: true as const }
    })
  const api = installMockWindowApi({
    configManager: { getConfig: vi.fn(async () => createMockConfig({ installations: [{ ...anInstallation(), ...options.installation }] })) },
    netManager: {
      queryURL: vi.fn(
        options.queryURL ??
          (async (url: string): Promise<string> => {
            const modid = url.split("/mod/")[1] ?? ""
            return details[modid] ?? JSON.stringify({ statuscode: "404" })
          })
      )
    },
    modsManager: { getInstalledMods, replaceModDbPage },
    pathsManager: { deletePath, downloadOnPath: options.downloadOnPath ?? vi.fn(async (_id: string, _url: string, folder: string, name: string) => `${folder}/${name}`) }
  })
  mountManageMods()
  return { api, scans: getInstalledMods, deletePath }
}

/** The row under "Mods with errors": the Installation check lists the same names in its body, hidden until opened. */
async function rowOf(name: string): Promise<HTMLElement> {
  await screen.findAllByText(name, {}, { timeout: 3000 })
  const visible = screen.getAllByText(name).filter((element) => !element.closest("[hidden]"))
  expect(visible).toHaveLength(1)
  return visible[0]?.closest("li") as HTMLElement
}

async function openedPanelBody(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  const toggle = await screen.findByRole("button", { name: "Installation check" }, { timeout: 3000 })
  if (toggle.getAttribute("aria-expanded") !== "true") await user.click(toggle)
  return document.getElementById(toggle.getAttribute("aria-controls") ?? "") as HTMLElement
}

describe("ManageMods: ModDB error pages saved as Mods", () => {
  it("offers Reinstall on a recognised entry in Mods with errors and not on a plain unreadable one", async () => {
    render({ errors: [aPage(CARRYON, "carryon", "2.0.0-rc.2"), { zipname: "broken.zip", path: `${MODS}/broken.zip` }] })

    expect(within(await rowOf(CARRYON)).getByTitle("Reinstall")).toBeTruthy()
    expect(within(await rowOf("broken.zip")).queryByTitle("Reinstall")).toBeNull()
  })

  it("explains the files in the Installation check, with one Reinstall per archive and Reinstall all only for several", async () => {
    const user = userEvent.setup()
    render({ errors: [aPage(CARRYON, "carryon", "2.0.0-rc.2"), aPage(DARKVISION, "darkvision", "1.3.9"), { zipname: "broken.zip", path: `${MODS}/broken.zip` }] })

    const body = await openedPanelBody(user)
    expect(within(body).getByText(/2 archives here are not Mods: they are error pages from the ModDB/)).toBeTruthy()
    expect(within(body).getAllByTitle("Reinstall")).toHaveLength(2)
    expect(within(body).getAllByTitle("Reinstall all")).toHaveLength(1)
  })

  it("has no Reinstall all for a single archive", async () => {
    const user = userEvent.setup()
    render({ errors: [aPage(CARRYON, "carryon", "2.0.0-rc.2")] })

    const body = await openedPanelBody(user)
    expect(within(body).getByText(/1 archive here is not a Mod/)).toBeTruthy()
    expect(within(body).getAllByTitle("Reinstall")).toHaveLength(1)
    expect(within(body).queryByTitle("Reinstall all")).toBeNull()
  })

  it("downloads the exact release to the staging name, swaps it in, then rescans", async () => {
    const user = userEvent.setup()
    const order: string[] = []
    const downloadOnPath = vi.fn(async (_id: string, _url: string, folder: string, name: string) => {
      order.push("download")
      return `${folder}/${name}`
    })
    const replaceModDbPage = vi.fn(async () => {
      order.push("swap")
      return { ok: true as const }
    })
    const { scans } = render({ errors: [aPage(CARRYON, "carryon", "2.0.0-rc.2")], downloadOnPath, replaceModDbPage })

    const row = await rowOf(CARRYON)
    const scansBefore = scans.mock.calls.length
    await user.click(within(row).getByTitle("Reinstall"))

    expect(await screen.findByText("1 archive reinstalled.")).toBeTruthy()
    expect(downloadOnPath).toHaveBeenCalledTimes(1)
    expect(downloadOnPath).toHaveBeenCalledWith(expect.any(String), CARRYON_RC2_URL, MODS, `${CARRYON}.reinstall`)
    expect(replaceModDbPage).toHaveBeenCalledWith(`${MODS}/${CARRYON}`)
    expect(order).toEqual(["download", "swap"])
    expect(scans.mock.calls.length).toBe(scansBefore + 1)
  })

  it("reinstalls all one after another and rescans once", async () => {
    const user = userEvent.setup()
    const releases: (() => void)[] = []
    const started: string[] = []
    const downloadOnPath = vi.fn(
      (_id: string, _url: string, folder: string, name: string) =>
        new Promise<string>((resolve) => {
          started.push(name)
          releases.push(() => resolve(`${folder}/${name}`))
        })
    )
    const { scans } = render({ errors: [aPage(CARRYON, "carryon", "2.0.0-rc.2"), aPage(DARKVISION, "darkvision", "1.3.9")], downloadOnPath })

    const body = await openedPanelBody(user)
    const scansBefore = scans.mock.calls.length
    await user.click(within(body).getByTitle("Reinstall all"))

    await waitFor(() => expect(started).toEqual([`${CARRYON}.reinstall`]))
    // The second download does not start before the first one has settled.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(started).toHaveLength(1)
    releases[0]?.()
    await waitFor(() => expect(started).toEqual([`${CARRYON}.reinstall`, `${DARKVISION}.reinstall`]))
    releases[1]?.()

    expect(await screen.findByText("2 archives reinstalled.")).toBeTruthy()
    expect(scans.mock.calls.length).toBe(scansBefore + 1)
  })

  it("does not guess when the exact release is gone, and says so", async () => {
    const user = userEvent.setup()
    const details = { carryon: aDetail(1, "carryon", [{ modversion: "2.0.0-rc.3", mainfile: "https://mods.vintagestory.at/download/1/CarryOn-rc3.zip" }]) }
    const downloadOnPath = vi.fn()
    const replaceModDbPage = vi.fn()
    render({ errors: [aPage(CARRYON, "carryon", "2.0.0-rc.2")], details, downloadOnPath, replaceModDbPage })

    await user.click(within(await rowOf(CARRYON)).getByTitle("Reinstall"))

    expect(await screen.findByText(`${CARRYON} was left as it is: version 2.0.0-rc.2 of this Mod is no longer on the ModDB. You can delete the file.`)).toBeTruthy()
    expect(downloadOnPath).not.toHaveBeenCalled()
    expect(replaceModDbPage).not.toHaveBeenCalled()
    expect(await rowOf(CARRYON)).toBeTruthy()
  })

  it("says the same for a modid the ModDB does not know", async () => {
    const user = userEvent.setup()
    const downloadOnPath = vi.fn()
    const replaceModDbPage = vi.fn()
    render({ errors: [aPage("ghost-1.0.zip", "ghost", "1.0")], downloadOnPath, replaceModDbPage })

    await user.click(within(await rowOf("ghost-1.0.zip")).getByTitle("Reinstall"))

    expect(await screen.findByText(/ghost-1\.0\.zip was left as it is: version 1\.0 of this Mod is no longer on the ModDB/)).toBeTruthy()
    expect(downloadOnPath).not.toHaveBeenCalled()
    expect(replaceModDbPage).not.toHaveBeenCalled()
  })

  it("takes the staged copy back out when the swap is refused, and says which archive failed", async () => {
    const user = userEvent.setup()
    const replaceModDbPage = vi.fn(async () => ({ ok: false as const, reason: "changed" as const }))
    const { deletePath } = render({ errors: [aPage(CARRYON, "carryon", "2.0.0-rc.2")], replaceModDbPage })

    await user.click(within(await rowOf(CARRYON)).getByTitle("Reinstall"))

    expect(await screen.findByText(`${CARRYON} could not be reinstalled, so it was left as it is. Try again in a moment.`)).toBeTruthy()
    expect(deletePath).toHaveBeenCalledWith(`${MODS}/${CARRYON}.reinstall`)
    expect(screen.queryByText("1 archive reinstalled.")).toBeNull()
  })

  it("does not swap after a failed download", async () => {
    const user = userEvent.setup()
    const downloadOnPath = vi.fn(async () => {
      throw new Error("network down")
    })
    const replaceModDbPage = vi.fn()
    const { deletePath } = render({ errors: [aPage(CARRYON, "carryon", "2.0.0-rc.2")], downloadOnPath, replaceModDbPage })

    await user.click(within(await rowOf(CARRYON)).getByTitle("Reinstall"))

    expect(await screen.findByText(`${CARRYON} could not be reinstalled, so it was left as it is. Try again in a moment.`)).toBeTruthy()
    expect(replaceModDbPage).not.toHaveBeenCalled()
    expect(deletePath).not.toHaveBeenCalled()
  })

  it("carries on with the next archive after one fails, and counts only the ones that worked", async () => {
    const user = userEvent.setup()
    const details = { ...DEFAULT_DETAILS, darkvision: aDetail(2, "darkvision", [{ modversion: "1.3.8", mainfile: DARKVISION_URL }]) }
    const downloadOnPath = vi.fn(async (_id: string, _url: string, folder: string, name: string) => `${folder}/${name}`)
    render({ errors: [aPage(DARKVISION, "darkvision", "1.3.9"), aPage(CARRYON, "carryon", "2.0.0-rc.2")], details, downloadOnPath })

    const body = await openedPanelBody(user)
    await user.click(within(body).getByTitle("Reinstall all"))

    expect(await screen.findByText("1 archive reinstalled.")).toBeTruthy()
    expect(screen.getByText(/darkvision-1\.3\.9\.zip was left as it is/)).toBeTruthy()
    expect(downloadOnPath).toHaveBeenCalledTimes(1)
  })

  it("keeps a disabled archive disabled", async () => {
    const user = userEvent.setup()
    const downloadOnPath = vi.fn(async (_id: string, _url: string, folder: string, name: string) => `${folder}/${name}`)
    const replaceModDbPage = vi.fn(async () => ({ ok: true as const }))
    render({ errors: [aPage(`${DARKVISION}.disabled`, "darkvision", "1.3.9")], downloadOnPath, replaceModDbPage })

    await user.click(within(await rowOf(`${DARKVISION}.disabled`)).getByTitle("Reinstall"))

    await waitFor(() => expect(replaceModDbPage).toHaveBeenCalledWith(`${MODS}/${DARKVISION}.disabled`))
    expect(downloadOnPath).toHaveBeenCalledWith(expect.any(String), DARKVISION_URL, MODS, `${DARKVISION}.disabled.reinstall`)
  })

  it("says the lookup failed, not that the version is gone, when the ModDB cannot be reached", async () => {
    const user = userEvent.setup()
    const downloadOnPath = vi.fn()
    const replaceModDbPage = vi.fn()
    render({
      errors: [aPage(CARRYON, "carryon", "2.0.0-rc.2")],
      queryURL: async () => {
        throw new Error("network down")
      },
      downloadOnPath,
      replaceModDbPage
    })

    await user.click(within(await rowOf(CARRYON)).getByTitle("Reinstall"))

    expect(await screen.findByText(`${CARRYON} could not be reinstalled, so it was left as it is. Try again in a moment.`)).toBeTruthy()
    expect(screen.queryByText(/no longer on the ModDB/)).toBeNull()
    expect(downloadOnPath).not.toHaveBeenCalled()
    expect(replaceModDbPage).not.toHaveBeenCalled()
  })

  it("does nothing while the Installation's Mods folder is in use", async () => {
    const user = userEvent.setup()
    const downloadOnPath = vi.fn()
    const replaceModDbPage = vi.fn()
    const { api } = render({ errors: [aPage(CARRYON, "carryon", "2.0.0-rc.2")], installation: { _backuping: true }, downloadOnPath, replaceModDbPage })

    await user.click(within(await rowOf(CARRYON)).getByTitle("Reinstall"))

    expect(await screen.findByText(/while/i)).toBeTruthy()
    expect(api.netManager.queryURL).not.toHaveBeenCalled()
    expect(downloadOnPath).not.toHaveBeenCalled()
    expect(replaceModDbPage).not.toHaveBeenCalled()
  })

  it("rescans even when the swap was refused, so the list shows the file as it is", async () => {
    const user = userEvent.setup()
    const replaceModDbPage = vi.fn(async () => ({ ok: false as const, reason: "changed" as const }))
    const { scans } = render({ errors: [aPage(CARRYON, "carryon", "2.0.0-rc.2")], replaceModDbPage })

    const row = await rowOf(CARRYON)
    const scansBefore = scans.mock.calls.length
    await user.click(within(row).getByTitle("Reinstall"))

    await screen.findByText(/could not be reinstalled/)
    await waitFor(() => expect(scans.mock.calls.length).toBe(scansBefore + 1))
  })

  it("leaves a page alone when a readable copy of the same Mod is already installed, and still reinstalls the others", async () => {
    const user = userEvent.setup()
    const downloadOnPath = vi.fn(async (_id: string, _url: string, folder: string, name: string) => `${folder}/${name}`)
    const replaceModDbPage = vi.fn(async () => ({ ok: true as const }))
    render({
      errors: [aPage(CARRYON, "carryon", "2.0.0-rc.2"), aPage(DARKVISION, "darkvision", "1.3.9")],
      mods: [aReadableMod("carryon", "2.0.0-rc.3")],
      downloadOnPath,
      replaceModDbPage
    })

    await user.click(within(await openedPanelBody(user)).getByTitle("Reinstall all"))

    expect(await screen.findByText("1 archive reinstalled.")).toBeTruthy()
    expect(screen.getByText(`${CARRYON} was left as it is: a working copy of this Mod is already installed, so putting this version back would leave two. You can delete the file.`)).toBeTruthy()
    expect(downloadOnPath).toHaveBeenCalledTimes(1)
    expect(downloadOnPath).toHaveBeenCalledWith(expect.any(String), DARKVISION_URL, MODS, `${DARKVISION}.reinstall`)
    expect(replaceModDbPage).toHaveBeenCalledTimes(1)
  })

  describe("two pages of one Mod and no readable copy", () => {
    const RC1 = "carryonlib-1.0.0-rc.1.zip"
    const RC2 = "carryonlib-1.0.0-rc.2.zip"
    const RC1_URL = "https://mods.vintagestory.at/download/5/CarryOnLib-rc1.zip"
    const RC2_URL = "https://mods.vintagestory.at/download/5/CarryOnLib-rc2.zip"
    const details = {
      carryonlib: aDetail(5, "carryonlib", [
        { modversion: "1.0.0-rc.2", mainfile: RC2_URL },
        { modversion: "1.0.0-rc.1", mainfile: RC1_URL }
      ])
    }

    it("reinstalls only the first and leaves the other page in place with the have-copy message", async () => {
      const user = userEvent.setup()
      const downloadOnPath = vi.fn(async (_id: string, _url: string, folder: string, name: string) => `${folder}/${name}`)
      const replaceModDbPage = vi.fn(async () => ({ ok: true as const }))
      render({ errors: [aPage(RC1, "carryonlib", "1.0.0-rc.1"), aPage(RC2, "carryonlib", "1.0.0-rc.2")], details, downloadOnPath, replaceModDbPage })

      await user.click(within(await openedPanelBody(user)).getByTitle("Reinstall all"))

      expect(await screen.findByText("1 archive reinstalled.")).toBeTruthy()
      expect(replaceModDbPage).toHaveBeenCalledTimes(1)
      expect(downloadOnPath).toHaveBeenCalledTimes(1)
      expect(screen.getByText(new RegExp(`${RC1.replace(/\./g, "\\.")} was left as it is: a working copy of this Mod is already installed`))).toBeTruthy()
    })

    it("reinstalls the newest version, whatever order the folder lists them in", async () => {
      const user = userEvent.setup()
      const downloadOnPath = vi.fn(async (_id: string, _url: string, folder: string, name: string) => `${folder}/${name}`)
      render({ errors: [aPage(RC1, "carryonlib", "1.0.0-rc.1"), aPage(RC2, "carryonlib", "1.0.0-rc.2")], details, downloadOnPath })

      await user.click(within(await openedPanelBody(user)).getByTitle("Reinstall all"))

      await screen.findByText("1 archive reinstalled.")
      expect(downloadOnPath).toHaveBeenCalledWith(expect.any(String), RC2_URL, MODS, `${RC2}.reinstall`)
      expect(downloadOnPath).not.toHaveBeenCalledWith(expect.any(String), RC1_URL, expect.anything(), expect.anything())
    })

    it("falls back to the older page when the newest one cannot be reinstalled", async () => {
      const user = userEvent.setup()
      const downloadOnPath = vi.fn(async (_id: string, _url: string, folder: string, name: string) => `${folder}/${name}`)
      const onlyRc1 = { carryonlib: aDetail(5, "carryonlib", [{ modversion: "1.0.0-rc.1", mainfile: RC1_URL }]) }
      render({ errors: [aPage(RC1, "carryonlib", "1.0.0-rc.1"), aPage(RC2, "carryonlib", "1.0.0-rc.2")], details: onlyRc1, downloadOnPath })

      await user.click(within(await openedPanelBody(user)).getByTitle("Reinstall all"))

      expect(await screen.findByText("1 archive reinstalled.")).toBeTruthy()
      expect(downloadOnPath).toHaveBeenCalledWith(expect.any(String), RC1_URL, MODS, `${RC1}.reinstall`)
    })
  })
})
