import assert from "node:assert/strict"
import { describe, it } from "vitest"

import { modArchiveFileName } from "../../../src/domain/mods/install"
import { MODDB_PAGE_BODY, moddbPageStagingName, parseModArchiveFileName } from "../../../src/domain/mods/moddbPage"
import { renameModArchiveTo } from "../../../src/domain/mods/scanInstalled"

/** The nine archives a player's "Update all" on 1.7.0-beta.15 turned into the ModDB's error page (#813). */
const REAL_NAMES: [string, string, string][] = [
  ["aculinaryartillery-2.0.0-dev.34.zip", "aculinaryartillery", "2.0.0-dev.34"],
  ["carryon-2.0.0-rc.2.zip", "carryon", "2.0.0-rc.2"],
  ["carryonlib-1.0.0-rc.2.zip", "carryonlib", "1.0.0-rc.2"],
  ["darkvision-1.3.9.zip", "darkvision", "1.3.9"],
  ["efmealsmodule-1.0.0-dev.11.zip", "efmealsmodule", "1.0.0-dev.11"],
  ["expandedfoods-2.0.0-dev.20.zip", "expandedfoods", "2.0.0-dev.20"],
  ["mannyextrafirearms-1.2.2.zip", "mannyextrafirearms", "1.2.2"],
  ["playermodellib-1.26.2.zip", "playermodellib", "1.26.2"],
  ["scaffolding-1.4.1.zip", "scaffolding", "1.4.1"]
]

describe("parseModArchiveFileName", () => {
  it("reads the modid and the whole version out of the names the launcher wrote, disabled or not", () => {
    for (const [name, modid, version] of REAL_NAMES) {
      assert.deepEqual(parseModArchiveFileName(name), { modid, version }, name)
      assert.deepEqual(parseModArchiveFileName(`${name}.disabled`), { modid, version }, `${name}.disabled`)
    }
  })

  it("is the inverse of modArchiveFileName, for an enabled and a disabled archive", () => {
    for (const [, modid, version] of REAL_NAMES) {
      for (const disabled of [false, true]) {
        assert.deepEqual(parseModArchiveFileName(modArchiveFileName({ mainfile: "", modidstr: modid, modversion: version }, disabled)), { modid, version })
      }
    }
  })

  it("answers undefined for any other name", () => {
    for (const name of ["carryon.zip", "-1.0.zip", "carryon-.zip", "CarryOn-1.0.zip", "carryon-1.0.ZIP", "carryon-1.0.tar.gz", "carryon-1.0.zip.reinstall", "carry-on-1.0.zip.DISABLED", ""]) {
      assert.equal(parseModArchiveFileName(name), undefined, name)
    }
  })
})

describe("moddbPageStagingName", () => {
  it("is a name neither the scan nor the game opens, and the launcher does not read as a Mod", () => {
    for (const name of ["carryon-2.0.0-rc.2.zip", "carryon-2.0.0-rc.2.zip.disabled"]) {
      const staging = moddbPageStagingName(name)
      assert.equal(parseModArchiveFileName(staging), undefined)
      assert.deepEqual(renameModArchiveTo(staging, true), { ok: false, reason: "not-a-mod-archive" })
      assert.deepEqual(renameModArchiveTo(staging, false), { ok: false, reason: "not-a-mod-archive" })
    }
  })
})

describe("MODDB_PAGE_BODY", () => {
  it("is exactly the 12 bytes the ModDB sends", () => {
    assert.equal(Buffer.byteLength(MODDB_PAGE_BODY, "ascii"), 12)
    assert.equal(MODDB_PAGE_BODY, "not an image")
  })
})
