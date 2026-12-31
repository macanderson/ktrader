/**
 * The second copy of the recording: a second private Blob store, named by its
 * token in `RECORDER_SECOND_BLOB_TOKEN`. Without it the recording is kept in
 * one store, and every report says so.
 */
export const SECOND_TOKEN = "RECORDER_SECOND_BLOB_TOKEN"

export const NO_SECOND_COPY = `${SECOND_TOKEN} is not set, so the recording is kept in one store only. Create a second private Blob store and set its read-write token to have two copies.`

export interface SecondCopy {
  /** The token of the second store. Null when there is none to use. */
  token: string | null
  /** Why the recording has one copy only, in a sentence. Null when it has two. */
  why: string | null
}

/** The store a read-write token belongs to: "vercel_blob_rw_<store>_<secret>". */
const storeOf = (token: string | undefined): string | null =>
  /^vercel_blob_rw_([A-Za-z0-9]+)_/
    .exec(token?.trim() ?? "")?.[1]
    ?.toLowerCase() ?? null

export function readSecondCopy(
  env: Readonly<Record<string, string | undefined>>
): SecondCopy {
  const token = env[SECOND_TOKEN]?.trim() ?? ""
  if (token === "") return { token: null, why: NO_SECOND_COPY }
  // The first copy is in S3 then, whatever is still set for the Blob store before it.
  if (env.DOCUMENTS_BUCKET?.trim()) return { token, why: null }
  const first =
    storeOf(env.BLOB_READ_WRITE_TOKEN) ??
    env.BLOB_STORE_ID?.trim()
      .replace(/^store_/, "")
      .toLowerCase() ??
    null
  if (
    token === env.BLOB_READ_WRITE_TOKEN?.trim() ||
    (first !== null && storeOf(token) === first)
  )
    return {
      token: null,
      why: `${SECOND_TOKEN} belongs to the store that holds the first copy. A second copy in the same store protects nothing, so the recording is kept in one store only. Set it to the token of another private Blob store.`,
    }
  return { token, why: null }
}
