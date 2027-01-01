/**
 * Takes keys out of a text before anybody can read it, on the Bot page and in
 * the server's log. An error from a library is not ours to word, and it can
 * quote the address or the key it failed with.
 */

import { accountsInName, hideArnAccounts } from "@ktrader/core/aws-account"

/**
 * Settings whose values nobody may see, by the end of their names. The bucket is among them
 * because its name holds the number of the AWS account.
 */
const SECRET_NAMES =
  /(?:_KEY|_KEY_ID|_TOKEN|_SECRET|PASSWORD|DATABASE_URL|^DOCUMENTS_BUCKET)$/
/** Shorter values are not secrets, and would be found in ordinary words. */
const SHORTEST_SECRET = 8

/** The passwords in an address, before its host or after its question mark, as written and as meant. */
function passwordsIn(value: string): string[] {
  const address = URL.parse(value)
  if (!address) return []
  const written = [
    address.password,
    /[?&]password=([^&#]*)/i.exec(value)?.[1] ?? "",
  ]
  return written.flatMap((password) => {
    try {
      return [password, decodeURIComponent(password)]
    } catch {
      return [password]
    }
  })
}

/** Everything in the bot's own settings that a text may not hold, the longest first. */
function secretsIn(env: Readonly<Record<string, string | undefined>>) {
  return Object.entries(env)
    .flatMap(([name, value]) =>
      value && SECRET_NAMES.test(name)
        ? // A key that spans lines can turn up one line at a time.
          [
            value,
            ...value.split(/\r?\n|\\n/),
            ...passwordsIn(value),
            // The number alone too: S3 quotes it in an ARN next to the bucket.
            ...(name === "DOCUMENTS_BUCKET" ? accountsInName(value) : []),
          ]
        : []
    )
    .map((secret) => secret.trim())
    .filter(
      (secret) =>
        secret.length >= SHORTEST_SECRET && !/^-----[^\n]*-----$/.test(secret)
    )
    .sort((a, b) => b.length - a.length)
}

/**
 * The text without a key, a token or an address that has a login in it. Known
 * shapes go first, then whatever is left of the bot's own settings, then the account in any ARN.
 */
export function redact(
  text: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): string {
  const shaped = text
    .replaceAll("\0", "")
    .replace(/-----BEGIN[\s\S]*?(?:-----END[^-]*-----|$)/g, "[a key was here]")
    // The login ends at the last @, because a password can hold one that nobody escaped.
    .replace(
      /\b[a-z][a-z\d+.-]*:\/\/(?:[^\s/@]*|[^\s/:@]*:\S*)@\S+/gi,
      "[an address was here]"
    )
    .replace(/\b(?:vercel_blob|npg|napi)_\w+/g, "[a token was here]")
  // By value first: what a setting holds goes as a whole, also when it is an ARN.
  const clean = secretsIn(env).reduce(
    (left, secret) => left.replaceAll(secret, "[a secret was here]"),
    shaped
  )
  return hideArnAccounts(clean, "[an account was here]")
}
