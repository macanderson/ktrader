/**
 * A document of one owner below `agent/<owner>/`. The owner is the viewer of the signed-in session,
 * never anything that a browser sent. It is in the name of the document and in the document, and
 * each read checks it.
 */
import type { Viewer } from "@ktrader/db"
import {
  type JsonDocument,
  jsonDocument,
  type Loaded,
} from "@ktrader/db/documents"

/** Once ktrader has tenants, this is the one function to change for conversations and their list. */
export const ownerOf = (viewer: Viewer): string => viewer.userId

/** The same document, which refuses whatever is not this owner's or cannot be read. */
export function ownDocument<T extends { owner: string }>(
  owner: string,
  name: string,
  parse: (saved: unknown) => T | null
): JsonDocument<T> {
  const document = jsonDocument(name, parse)
  return {
    ...document,
    async load(from): Promise<Loaded<T>> {
      const found = await document.load(from)
      if (found.etag !== null && found.value?.owner !== owner)
        throw new Error(
          "A saved conversation is damaged or belongs to somebody else."
        )
      return found
    },
  }
}
