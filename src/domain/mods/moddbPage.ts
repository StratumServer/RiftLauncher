import { MOD_DISABLED_SUFFIX } from "./scanInstalled"

/**
 * The whole body the ModDB sends instead of an archive to a download whose Accept header it does not
 * recognise (#813): 200, text/html, these 12 ASCII bytes. 1.7.0-beta.15 and older saved it as the Mod.
 */
export const MODDB_PAGE_BODY = "not an image"

/**
 * The modid and version a file named by modArchiveFileName carries, disabled or not, or undefined for
 * any other name. Vintage Story modids are lowercase letters and digits, so the first "-" ends it.
 * Exact `.zip` and `.disabled` case, because the launcher only ever writes them lowercase.
 */
export function parseModArchiveFileName(fileName: string): { modid: string; version: string } | undefined {
  const base = fileName.endsWith(MOD_DISABLED_SUFFIX) ? fileName.slice(0, -MOD_DISABLED_SUFFIX.length) : fileName
  const match = /^([a-z0-9]+)-(.+)\.zip$/.exec(base)
  return match?.[1] && match[2] ? { modid: match[1], version: match[2] } : undefined
}

/**
 * Where a reinstalled archive lands before it replaces the page: beside it, under a name the game and
 * the scan both skip (neither .zip nor .zip.disabled).
 */
export function moddbPageStagingName(fileName: string): string {
  return `${fileName}.reinstall`
}
