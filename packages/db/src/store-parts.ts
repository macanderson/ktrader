/** What the stores of `blob.ts` and `s3-documents.ts` have in common. */

/** Always a copy. (`slice` would not be one: a Node `Buffer` gives a view of the same memory.) */
export const toBytes = (body: string | Uint8Array): Uint8Array =>
  typeof body === "string"
    ? new TextEncoder().encode(body)
    : new Uint8Array(body)

/** Plain segments only: a name can never climb out of its folder. */
export function checked(name: string): string {
  if (!/^[A-Za-z0-9_][\w.=-]*(\/[A-Za-z0-9_][\w.=-]*)*$/.test(name))
    throw new Error(`not a document name: ${JSON.stringify(name)}`)
  return name
}

/** How long one request to a store on the network may take. */
export const TIMEOUT_MS = 10_000

/**
 * A proxy that compresses an answer marks its ETag as weak (`W/"..."`), and a
 * conditional write only accepts the original. An empty one would silently turn a
 * conditional write into an unconditional one.
 */
export function strong(etag: string): string {
  if (etag === "") throw new Error("The store sent no ETag.")
  return etag.replace(/^W\//, "")
}
