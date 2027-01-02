/**
 * Takes what looks like a secret out of what a step of the agent shows. The secrets of this
 * deployment are known by value and go in `server/secrets.ts`. These are the ones nobody knows
 * beforehand, such as a key that the owner pasted or that stood in a log a coding session read.
 */
const HIDDEN = "[hidden]"

const SECRETS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk)-[\w-]{16,}/g,
  /\b(?:sk|rk|whsec)_[A-Za-z0-9_]{16,}/g,
  /\b(?:gh[opsur]_[A-Za-z0-9]{20,}|github_pat_\w{20,})/g,
  /\bvercel_blob_rw_\w+/g,
  /\bA[KS]IA[A-Z0-9]{16}\b/g,
  /\bxox[abeoprs]-[\w-]{10,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g,
  /(?<=\bBearer\s+)[\w.~+/=-]{12,}/gi,
  // The password in an address.
  /(?<=:\/\/[^\s/:@]*:)[^\s/@]+(?=@)/g,
]

/** Names whose text is a secret, whatever it looks like. */
const SECRET_NAME =
  /(?:^|_)(?:api_?key|private_?key|access_?key|secret_?key|token|secret|password|passphrase|authorization|cookie)$/
/** "key" alone also names rows and settings, so its text has to look made up by a machine. */
const MAYBE_SECRET_NAME = /(?:^|_)key$/
const LOOKS_RANDOM = /^(?=.*\d)[\w+/=-]{20,}$/

const snake = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replaceAll("-", "_")
    .toLowerCase()

export const hideSecrets = (text: string): string =>
  SECRETS.reduce((clean, secret) => clean.replace(secret, HIDDEN), text)

/** For `JSON.stringify`. */
export function hideSecretValue(name: string, value: unknown): unknown {
  if (typeof value !== "string" || value === "") return value
  const named = snake(name)
  return SECRET_NAME.test(named) ||
    (MAYBE_SECRET_NAME.test(named) && LOOKS_RANDOM.test(value))
    ? HIDDEN
    : hideSecrets(value)
}
