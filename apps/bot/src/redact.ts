/**
 * Takes keys out of a text before anybody can read it, on the Bot page and in
 * the server's log. An error from a library is not ours to word, and it can
 * quote the address or the key it failed with.
 */

/** The text without a key, a token or an address that has a login in it. */
export const redact = (text: string): string =>
  text
    .replaceAll("\0", "")
    .replace(/-----BEGIN[\s\S]*?(?:-----END[^-]*-----|$)/g, "[a key was here]")
    // The login ends at the last @, because a password can hold one that nobody escaped.
    .replace(
      /\b[a-z][a-z\d+.-]*:\/\/(?:[^\s/@]*|[^\s/:@]*:\S*)@\S+/gi,
      "[an address was here]"
    )
    .replace(/\b(?:vercel_blob|npg|napi)_\w+/g, "[a token was here]")
