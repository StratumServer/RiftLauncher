/**
 * Interpretation of ModDB v1 API responses (`mods.vintagestory.at/api/*`).
 *
 * Every v1 endpoint answers with a real HTTP 200 whether the call succeeded or not: the
 * application-level result lives in a `statuscode` field that is itself a STRING ("200" on success,
 * "404" on a missing mod, never a bare number). `src/ipc/network.ts` only catches transport failures
 * (a non-2xx status, a timeout, an oversized body), so nothing below the renderer hooks has ever
 * looked at this field. A caller that skips it and trusts the body outright gets `undefined` back on
 * every application error, typed as whatever it asked for.
 *
 * What follows reads the envelope first, the way every v1 caller has to: deserialize, check
 * `statuscode`, only then trust the payload. It is deliberately tolerant beyond that. The catalog
 * that `/mods` returns is close to eight thousand entries maintained by hundreds of different
 * authors through a web form, not a schema, so a single odd entry is dropped rather than voiding the
 * page, the same trade-off {@link ../mods/scanInstalled} makes for a folder of archives.
 *
 * One PHP quirk this module does not yet have to handle: `/api/updates` (not called by the launcher
 * today, but a natural next caller of this file) reports its `updates` map as a JSON OBJECT when it
 * has entries and as an EMPTY ARRAY `[]` when it does not, because PHP has one type for both and
 * `json_encode` guesses from whichever is present. A future reader for that endpoint needs to accept
 * both shapes for the same field, not just an object.
 */

import { moddbListingDownloadUrl } from "../moddbVisibility"
import { isRecord } from "../records"

/** Why a v1 response could not be trusted. */
export type ModDbApiFailure = "api-error" | "malformed-response"

/**
 * The result of reading one v1 response.
 *
 * `statusCode` rides along on failure when the envelope had one to report, so a caller can log the
 * application's own reason (a "404" reads very differently from no status at all).
 */
export type ModDbResponse<T> = { ok: true; payload: T } | { ok: false; reason: ModDbApiFailure; statusCode?: string }

/** The string v1 uses to mean success. Every other value, including a missing field, is a failure. */
const SUCCESS_STATUS_CODE = "200"

/** True for a value the ModDB would consider filled in: a non-blank string, or anything else defined. */
function present(value: unknown): boolean {
  return typeof value === "string" ? value.trim().length > 0 : value !== undefined && value !== null
}

/**
 * Cleans one of the ModDB's string arrays.
 *
 * `/api/mods` renders an empty tag or identifier list as `[""]`, a single empty string, rather than
 * `[]`. It is an artifact of a SQL `GROUP_CONCAT` that comes back `NULL` when there is nothing to
 * concatenate, exploded on a comma regardless of whether it held anything. `/api/mod/{id}` does not
 * share the bug for the same field on the same mod. Trimming and dropping empty entries makes the
 * two endpoints agree, and is harmless on the endpoint that never had the bug in the first place.
 */
function cleanStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

/**
 * Reads a v1 envelope: JSON.parse, then the `statuscode` gate, then one field of the body.
 *
 * The order is the whole point. Checking `statuscode` before trusting anything else is what makes an
 * application-level "404" distinguishable from a payload this reader does not recognise, and reading
 * the body before either is what makes both of those distinguishable from text that never was JSON.
 */
function readV1<T>(rawText: string, field: string, read: (value: unknown) => T | undefined): ModDbResponse<T> {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { ok: false, reason: "malformed-response" }
  }

  if (!isRecord(parsed)) return { ok: false, reason: "malformed-response" }

  const statusCode = typeof parsed["statuscode"] === "string" ? parsed["statuscode"] : undefined
  if (statusCode !== SUCCESS_STATUS_CODE) return { ok: false, reason: "api-error", statusCode }

  const payload = read(parsed[field])
  return payload === undefined ? { ok: false, reason: "malformed-response", statusCode } : { ok: true, payload }
}

/** One `/api/mods` entry, tolerant of everything beyond the fields the launcher keys off. */
export interface ModDbModSummary extends Record<string, unknown> {
  modid: number
  name: string
  modidstrs: string[]
  tags: string[]
}

function readModSummary(value: unknown): ModDbModSummary | undefined {
  if (!isRecord(value)) return undefined

  const { modid, name } = value
  if (typeof modid !== "number" || typeof name !== "string" || name.trim().length === 0) return undefined

  return { ...value, modid, name, modidstrs: cleanStrings(value["modidstrs"]), tags: cleanStrings(value["tags"]) }
}

/**
 * Reads `GET /api/mods`.
 *
 * An entry with no usable `modid` or `name` is dropped rather than voiding the whole search: on a
 * catalog this size, refusing the entire list over one bad row would be worse than showing 7999 of
 * the 8000 mods that asked for it.
 */
export function parseModListResponse(rawText: string): ModDbResponse<ModDbModSummary[]> {
  return readV1(rawText, "mods", (value) => {
    if (!Array.isArray(value)) return undefined
    return value.map(readModSummary).filter((entry): entry is ModDbModSummary => entry !== undefined)
  })
}

/** One `/api/mod/{id}` result, tolerant of everything beyond the fields the launcher keys off. */
export interface ModDbModDetail extends Record<string, unknown> {
  modid: number
  name: string
  /** Always a list of strings, whatever the API sent: see {@link readModDetail}. */
  tags: string[]
  /** Always a list of objects, each with string `modversion` and string-only `tags`: see {@link readRelease}. */
  releases: Record<string, unknown>[]
  logofile?: string
  /** The description as the HTML its author wrote. Shown only through {@link modDescriptionParagraphs}, never as markup. */
  text?: string
  author?: string
  side?: string
  downloads?: number
  follows?: number
}

/**
 * Cleans one entry of a detail's `releases` array.
 *
 * Every reader downstream, the update scan, the release list, the modpack planner, treats a release
 * as an object with a string `modversion` and a `tags` array of strings, because that is what the
 * ModDB documents. It is not what the ModDB always sends: a listing has been seen with a `null` in
 * the array and with `null` under `tags`, which is what took the Manage Mods page down in beta.7.
 *
 * `modversion` is coerced to an empty string rather than dropping the release, because
 * `src/domain/mods/importModpack.ts` falls back on `releases[0]` when no version matches:
 * removing an entry here would silently shift which file "install newest" picks. Every reader
 * already treats a falsy `modversion` as unusable, so an empty one costs that release nothing but
 * the version comparisons it could never have taken part in anyway.
 */
function readRelease(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined
  return { ...value, mainfile: releaseDownloadUrl(value), tags: cleanStrings(value["tags"]), modversion: typeof value["modversion"] === "string" ? value["modversion"] : "" }
}

/**
 * Where a release's archive is downloaded from, the one URL every install, update and modpack
 * import fetches.
 *
 * `mainfile` used to be an absolute CDN URL. Since the ModDB routed its legacy API through its
 * download counter (anegostudios/vsmoddb b18c721180, 2026-12-16) it is a path relative to the site,
 * and one with an empty id at that, "/download//<name>", which the server answers with a 400
 * (#813). The `fileid` beside it is still right, and `/download?fileid=<id>` is the address the
 * site itself counts and redirects to the CDN.
 *
 * An absolute https `mainfile` is kept as sent, so the old shape still downloads straight from
 * the CDN if the ModDB goes back to it. Anything else is rebuilt from the file id, checked the way
 * {@link releaseFileIdForVersion} checks it because it ends up in a URL. A release with neither has
 * no download, and an empty string is what the download refuses.
 */
function releaseDownloadUrl(release: Record<string, unknown>): string {
  const { mainfile, fileid } = release
  if (typeof mainfile === "string" && mainfile.startsWith("https://")) return mainfile
  return typeof fileid === "number" && Number.isSafeInteger(fileid) && fileid > 0 ? moddbListingDownloadUrl(fileid) : ""
}

function readModDetail(value: unknown): ModDbModDetail | undefined {
  if (!isRecord(value)) return undefined

  const { modid, name } = value
  if (typeof modid !== "number" || typeof name !== "string" || name.trim().length === 0) return undefined

  // The install popup maps `releases` directly, so a detail without the array would crash it
  // instead of reaching its failure state. Unlike modid and name this is not a field the API is
  // known to always send, hence the explicit check rather than trusting the shape.
  const releases = value["releases"]
  if (!Array.isArray(releases)) return undefined

  // Kept only when they have the type every reader assumes. #370 took the page down on a null
  // where a list was expected, and these five are rendered as text and counts.
  const { text, author, side, downloads, follows, ...rest } = value

  return {
    ...rest,
    modid,
    name,
    // Mod-level tags carry the same `null` the Vanilla Variants listing shipped in beta.7. The
    // installed filters tolerate it on their own since #371, cleaning it here makes that tolerance
    // a second line rather than the only one.
    tags: cleanStrings(value["tags"]),
    releases: releases.map(readRelease).filter((release): release is Record<string, unknown> => release !== undefined),
    ...(typeof value["logofile"] === "string" ? { logofile: value["logofile"] } : {}),
    ...(typeof text === "string" ? { text } : {}),
    ...(typeof author === "string" ? { author } : {}),
    ...(typeof side === "string" ? { side } : {}),
    ...(Number.isFinite(downloads) ? { downloads: downloads as number } : {}),
    ...(Number.isFinite(follows) ? { follows: follows as number } : {})
  }
}

/** Code, not prose: comments, scripts and styles go whole, body included. An unclosed one runs to the end, as it would in a browser. */
const NON_PROSE = /<!--[\s\S]*?(?:-->|$)|<(script|style)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi

/** Tags that end a paragraph. */
const BLOCK_BOUNDARY = /<\/?(?:p|br|li|h[1-6]|div|tr|blockquote)\b[^<>]*>/gi

/** Any other tag. `[^<>]` rather than `[^>]`: a stray `<` ends the attempt at the next one instead of rescanning to the end, which keeps a hostile description linear. */
const ANY_TAG = /<[^<>]*>/g

const ENTITY = /&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi

const NAMED_ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }

function decodeEntity(entity: string, decimal: string | undefined, hex: string | undefined, name: string | undefined): string {
  if (name !== undefined) return NAMED_ENTITIES[name.toLowerCase()] ?? entity
  const code = decimal !== undefined ? Number(decimal) : parseInt(hex ?? "", 16)
  // String.fromCodePoint throws past U+10FFFF, and a lone surrogate or a NUL is not text worth showing.
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return entity
  return String.fromCodePoint(code)
}

/**
 * A ModDB description (`/api/mod/{id}` `text`, HTML) as plain-text paragraphs.
 *
 * Block tags cut paragraphs, script and style bodies are dropped, every other tag is stripped and
 * entities are decoded in a single pass, so `&amp;lt;` reads `&lt;` and not `<`. The result is
 * meant for React text children: safety rests on React escaping it, not on this function, and the
 * worst a mistake here can do is show a stray `<`.
 *
 * ponytail: formatting, links and images are lost. The panel's ModDB button opens the full page;
 * a sanitizer and rich rendering are the upgrade if players ask for them.
 */
export function modDescriptionParagraphs(html: unknown): string[] {
  if (typeof html !== "string") return []

  return html
    .replace(/\s+/g, " ")
    .replace(NON_PROSE, "")
    .replace(BLOCK_BOUNDARY, "\n")
    .replace(ANY_TAG, "")
    .split("\n")
    .map((paragraph) => paragraph.replace(ENTITY, decodeEntity).trim())
    .filter((paragraph) => paragraph.length > 0)
}

/**
 * Reads `GET /api/mod/{id}`.
 *
 * A mod that does not exist answers `{"statuscode":"404"}` with no `mod` field at all, which the
 * `statuscode` gate in {@link readV1} already turns into `api-error` before this ever runs.
 */
export function parseModDetailResponse(rawText: string): ModDbResponse<ModDbModDetail> {
  return readV1(rawText, "mod", readModDetail)
}

/**
 * The file id of the release named `modversion` on a `/api/mod/{id}` detail, when it carries a
 * usable one.
 *
 * By name rather than by position: the launcher's own listing counter (#477) has to reach the
 * entry for the version being run, and `releases[0]` is whichever entry was uploaded last, which
 * is a different one on every launch during a beta. A version with no entry answers undefined,
 * which is a normal state rather than a failure: the entry is uploaded after the release.
 *
 * The id is checked rather than trusted because it ends up in a URL.
 */
export function releaseFileIdForVersion(detail: ModDbModDetail, modversion: string): number | undefined {
  if (modversion.length === 0) return undefined
  const fileId = detail.releases.find((release) => release["modversion"] === modversion)?.["fileid"]
  return typeof fileId === "number" && Number.isSafeInteger(fileId) && fileId > 0 ? fileId : undefined
}

/** One entry of a `name`-and-id list: `/api/authors`, `/api/gameversions` or `/api/tags`. */
export interface ModDbNamedEntry extends Record<string, unknown> {
  name: string
}

/**
 * Reads one list entry, requiring only that it carry a usable `name` and something under `idKey`.
 *
 * The id field is read by name rather than type-checked, because its type is not even consistent
 * across these three endpoints: `tags[].tagid` is a JSON string, `gameversions[].tagid` is a JSON
 * number far outside `int32` range. Requiring "present" rather than "a string" or "a number" is what
 * keeps this one reader correct for all three instead of rejecting two of them.
 */
function readNamedEntry(value: unknown, idKey: string): ModDbNamedEntry | undefined {
  if (!isRecord(value)) return undefined
  if (!present(value[idKey]) || !present(value["name"])) return undefined

  const { name } = value
  if (typeof name !== "string") return undefined

  return { ...value, name }
}

function readNamedList(value: unknown, idKey: string): ModDbNamedEntry[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.map((entry) => readNamedEntry(entry, idKey)).filter((entry): entry is ModDbNamedEntry => entry !== undefined)
}

/** Reads `GET /api/authors`. Callers must have already narrowed the search with `?name=`. */
export function parseAuthorsResponse(rawText: string): ModDbResponse<ModDbNamedEntry[]> {
  return readV1(rawText, "authors", (value) => readNamedList(value, "userid"))
}

/** Reads `GET /api/gameversions`. */
export function parseGameVersionsResponse(rawText: string): ModDbResponse<ModDbNamedEntry[]> {
  return readV1(rawText, "gameversions", (value) => readNamedList(value, "tagid"))
}

/** Reads `GET /api/tags`. */
export function parseTagsResponse(rawText: string): ModDbResponse<ModDbNamedEntry[]> {
  return readV1(rawText, "tags", (value) => readNamedList(value, "tagid"))
}
