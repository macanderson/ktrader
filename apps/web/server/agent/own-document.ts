/**
 * A document of one tenant below `agent/<tenant>/`. The tenant is that of the signed-in session
 * (`tenantOf`), never anything that a browser sent. It is in the name of the document and in the
 * document, as `owner`, and each read checks it.
 */
import {
  type JsonDocument,
  jsonDocument,
  type Loaded,
} from "@ktrader/db/documents"

/** The same document, which refuses whatever is not this tenant's or cannot be read. */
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
