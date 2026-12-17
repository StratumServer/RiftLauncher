/**
 * Fetching one artifact over HTTPS onto disk, without the worker plumbing.
 *
 * The worker thread is a shim over this module, the same split extraction.ts
 * and innoExtraction.ts already use, so the same code can be driven from a test
 * or a script. Nothing here touches Electron or `worker_threads`.
 *
 * The bytes land in a temporary sibling file and are only renamed onto the
 * caller's name once the length and the digest both check out, so a truncated
 * or swapped payload never appears under the name the rest of the launcher
 * trusts.
 */

import { createWriteStream, lstatSync, renameSync, unlinkSync } from "node:fs"
import { createHash } from "node:crypto"
import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http"
import { request as httpRequest } from "node:http"
import { request as httpsRequest } from "node:https"
import fse from "fs-extra"
import { join } from "node:path"

// Relative so the module stays importable from a plain test run, like extraction.ts.
import { assertAllowedDownloadUrl, assertAllowedRedirectUrl, assertSafeFileName, DOWNLOAD_TEMP_FILE_NAMESPACE, optimumTestOrigin } from "../validation"

const MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 30_000

/**
 * How many redirects one download follows.
 *
 * Three, because that is what the longest real chain needs: GitHub's
 * `releases/latest/download/<name>` answers with a 302 to
 * `releases/download/<tag>/<name>`, which answers with a second 302 to the
 * signed asset CDN. Three leaves one hop of slack and still turns a redirect
 * loop into a refusal rather than a spin.
 */
const MAX_DOWNLOAD_REDIRECTS = 3

/** A download failure with an HTTP response status, when a server refused the request. */
export class DownloadError extends Error {
  constructor(readonly statusCode?: number) {
    super("Download failed")
    this.name = "DownloadError"
  }
}

function isRedirectStatus(statusCode: number): boolean {
  return statusCode === 301 || statusCode === 302 || statusCode === 303 || statusCode === 307 || statusCode === 308
}

export { DOWNLOAD_TEMP_FILE_NAMESPACE }

/** The `https.request` shape, so a test can answer without a socket. */
export type DownloadRequestFn = (url: URL, options: RequestOptions, callback: (response: IncomingMessage) => void) => ClientRequest

/**
 * Node's own transport, picked per URL.
 *
 * Every real download is `https:`; the `http:` arm exists for the loopback
 * source override (see `optimumTestOrigin` in src/ipc/validation.ts), which is
 * the only thing that can produce one, and which the check below re-confirms
 * before a request is made.
 */
const nodeRequest: DownloadRequestFn = (url, options, callback) => (url.protocol === "http:" ? httpRequest : httpsRequest)(url, options, callback)

export interface DownloadOptions {
  /** Download URL. Checked against the allow-list in `src/ipc/validation.ts`. */
  url: unknown
  /** Folder the file lands in. Created when missing. */
  outputPath: string
  /**
   * Name to save under, exactly as given. It used to gain a `.zip` suffix
   * whatever the format really was, which is how a Linux `.tar.gz` and a
   * Windows `.exe` both ended up on disk as `<version>.zip` and broke
   * extraction and the installer alike.
   */
  fileName: unknown
  /** MD5 the finished file has to match, when the caller knows one. */
  expectedMd5?: unknown
  /**
   * SHA-256 the finished file has to match, when the caller knows one.
   *
   * Beside the MD5 rather than replacing it: the game catalog publishes MD5 and
   * nothing else, and Optimum's overlay manifest publishes SHA-256 and nothing
   * else. Whichever one is set picks the digest the file is hashed with, so
   * neither source pays for the other's choice, and setting both is a caller
   * bug that resolves in favour of SHA-256.
   */
  expectedSha256?: unknown
  /**
   * Ceiling on the response, when the caller knows one smaller than the global
   * {@link MAX_DOWNLOAD_BYTES}. Checked against the declared length up front and
   * against the running total as bytes arrive, so a lying `Content-Length` costs
   * the cap and not the disk.
   */
  maxBytes?: number
  /** Transport, defaulting to Node's `https.request`. */
  request?: DownloadRequestFn
  /** Called with 0 to 100 as the bytes arrive, and once with 100 at the end. */
  onProgress?: (progress: number) => void
}

/**
 * Downloads one URL into one folder.
 *
 * @param options Source, destination, and how to report progress.
 * @returns The path the finished file was renamed onto.
 * @throws Synchronously when the file name could escape the folder. That is a
 * caller bug rather than a failed download, and it stays a synchronous throw
 * because the worker used to make this check at module scope, where it faulted
 * the thread instead of posting a download failure.
 * @throws Asynchronously, as a rejection, for every transport, filesystem,
 * length and digest failure. The error message stays "Download failed". An
 * HTTP response status is retained for callers that distinguish a missing
 * release asset from a transport failure; the worker protocol still reports
 * the same uniform message.
 */
export function runDownload(options: DownloadOptions): Promise<string> {
  const { url, outputPath, fileName, expectedMd5, expectedSha256, maxBytes = MAX_DOWNLOAD_BYTES, request = nodeRequest, onProgress } = options
  const byteCeiling = Math.min(maxBytes, MAX_DOWNLOAD_BYTES)
  const pathToDownload = join(outputPath, assertSafeFileName(fileName, "download file name"))
  const temporaryPath = `${pathToDownload}.${DOWNLOAD_TEMP_FILE_NAMESPACE}.${process.pid}.${Date.now()}.part`
  const expectedDigest = typeof expectedSha256 === "string" ? expectedSha256 : expectedMd5

  return new Promise<string>((resolvePromise, rejectPromise) => {
    let settled = false
    let activeRequest: ClientRequest | undefined
    let responseStream: IncomingMessage | undefined
    let writer: ReturnType<typeof createWriteStream> | undefined
    const digest = createHash(typeof expectedSha256 === "string" ? "sha256" : "md5")

    function fail(statusCode?: number): void {
      if (settled) return
      settled = true
      activeRequest?.destroy()
      responseStream?.destroy()
      // Reject only once the partial file is closed and gone: on Windows an open
      // or half-deleted file blocks the caller from removing its folder.
      void (async (): Promise<void> => {
        const stream = writer
        if (stream && !stream.closed)
          await new Promise<void>((resolveClose) => {
            stream.once("close", resolveClose)
            stream.destroy()
          })
        await fse.remove(temporaryPath).catch(() => undefined)
        rejectPromise(new DownloadError(statusCode))
      })()
    }

    try {
      const parsedUrl = assertAllowedDownloadUrl(url)
      if (fse.existsSync(pathToDownload) && lstatSync(pathToDownload).isSymbolicLink()) throw new Error("Refusing to replace a symbolic link")
      if (fse.existsSync(temporaryPath)) unlinkSync(temporaryPath)

      // TLS for everything but the loopback source override, which has no
      // certificate to present and nothing on the wire to protect.
      if (parsedUrl.protocol !== "https:" && parsedUrl.origin !== optimumTestOrigin()) {
        fail()
        return
      }

      /**
       * Makes one request and, when the answer is a redirect, makes the next one.
       *
       * Every hop is checked again before it is followed (see
       * REDIRECT_URL_RULES in src/ipc/validation.ts), so a redirect can only
       * ever move the download between hosts the launcher already trusts, and
       * the hop count bounds a loop. No `Authorization` header is ever set on
       * the first request, so there is none to leak across a hop either.
       *
       * A superseded request keeps its own `error` listener, which checks
       * identity before failing the download: a socket closing behind a
       * redirect that was already followed is not a failed download.
       */
      const send = (target: URL, redirectsLeft: number): void => {
        // Exactly "*/*": mods.vintagestory.at answers any other GET Accept that names neither
        // text/html nor application/json with a 200 "not an image" page instead of its 302 to the
        // CDN, and that page would land in the Mods folder as the archive (#813).
        const outgoing = request(target, { method: "GET", headers: { Accept: "*/*" } }, (response) => {
          if (settled || outgoing !== activeRequest) {
            response.resume()
            return
          }

          responseStream = response
          const statusCode = response.statusCode ?? 0
          const contentLength = Number(response.headers["content-length"])

          if (isRedirectStatus(statusCode)) {
            response.resume()
            responseStream = undefined
            const location = response.headers["location"]

            if (redirectsLeft <= 0 || typeof location !== "string") {
              fail()
              return
            }

            let nextUrl: URL
            try {
              nextUrl = assertAllowedRedirectUrl(new URL(location, target).toString())
            } catch {
              fail()
              return
            }

            send(nextUrl, redirectsLeft - 1)
            return
          }

          if (statusCode < 200 || statusCode >= 300 || (Number.isFinite(contentLength) && (contentLength < 0 || contentLength > byteCeiling))) {
            response.resume()
            fail(statusCode < 200 || statusCode >= 300 ? statusCode : undefined)
            return
          }

          // A host that answers a download with a web page must never have that page saved as the
          // file: the ModDB does it (200 text/html) for a request it does not recognise (#813).
          // Redirects were followed above, and a missing Content-Type is accepted as before.
          const contentType = response.headers["content-type"]
          if (typeof contentType === "string" && contentType.split(";")[0]?.trim().toLowerCase() === "text/html") {
            response.resume()
            fail()
            return
          }

          try {
            fse.ensureDirSync(outputPath)
            if (lstatSync(outputPath).isSymbolicLink()) throw new Error("Download destination is a symbolic link")
            writer = createWriteStream(temporaryPath, { flags: "wx" })
          } catch {
            fail()
            return
          }

          let downloadedLength = 0
          let lastReportedProgress = 0

          const reportProgress = (chunk: Buffer): void => {
            if (settled) return
            downloadedLength += chunk.length
            digest.update(chunk)
            if (downloadedLength > byteCeiling) {
              fail()
              return
            }

            if (Number.isFinite(contentLength) && contentLength > 0) {
              // Keep completion on the single explicit report below. A response can
              // reach 100% before the writable stream emits its finish event.
              const progress = Math.min(99, Math.round((downloadedLength / contentLength) * 100))
              if (progress > lastReportedProgress) {
                lastReportedProgress = progress
                onProgress?.(progress)
              }
            }
          }

          response.on("data", reportProgress)
          response.on("aborted", () => fail())
          response.on("error", () => fail())
          writer.on("error", () => fail())
          writer.on("finish", () => {
            if (settled) return
            try {
              if (Number.isFinite(contentLength) && contentLength >= 0 && downloadedLength !== contentLength) throw new Error("Downloaded artifact length mismatch")
              if (typeof expectedDigest === "string" && digest.digest("hex") !== expectedDigest.toLowerCase()) throw new Error("Downloaded artifact digest mismatch")
              if (fse.existsSync(pathToDownload)) {
                const existing = lstatSync(pathToDownload)
                if (existing.isDirectory() || existing.isSymbolicLink()) throw new Error("Refusing to replace an unsafe download target")
                unlinkSync(pathToDownload)
              }
              renameSync(temporaryPath, pathToDownload)
              settled = true
              onProgress?.(100)
              resolvePromise(pathToDownload)
            } catch {
              fail()
            }
          })

          response.pipe(writer)
        })

        activeRequest = outgoing
        outgoing.setTimeout(DOWNLOAD_TIMEOUT_MS, () => outgoing.destroy(new Error("Download timed out")))
        outgoing.on("error", () => {
          if (outgoing === activeRequest) fail()
        })
        outgoing.end()
      }

      send(parsedUrl, MAX_DOWNLOAD_REDIRECTS)
    } catch {
      fail()
    }
  })
}
