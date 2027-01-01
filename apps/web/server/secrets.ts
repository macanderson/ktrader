/**
 * Takes the secrets of this deployment out of a text before it leaves the server
 * or goes into the log. An error from a library is not ours to word, and it can
 * name what is secret.
 */

import { accountsInName, hideArnAccounts } from "@ktrader/core/aws-account"

/**
 * Settings whose values nobody may see. A key, a token, a secret and a password are known
 * by the end of the name, so a new one is hidden although nobody adds it here. By the
 * start: addresses that are secret or hold a password, the bucket, whose name holds the number of
 * the AWS account, and all that a service brings along.
 */
const SECRET_NAMES =
  /_(KEY|TOKEN|SECRET|PASSWORD)$|^(DATABASE_URL|DATABASE_OWNER_URL$|DOCUMENTS_BUCKET$|POSTGRES_|PG|BLOB_|KALSHI_|RECORDER_NOTIFY_URL$|STRIPE_|VAULT_|VALKEY_|AWS_SE(CRET|SSION)|((BETTER_)?AUTH|STREAM)_(?!URL$))/
/** Shorter values are not secrets, and would be found in ordinary words. */
const SHORTEST_SECRET = 8

/** The password inside an address such as DATABASE_URL, as it is written there and as it is meant. */
function passwordsIn(value: string): string[] {
  const password = URL.parse(value)?.password ?? ""
  try {
    return [password, decodeURIComponent(password)]
  } catch {
    return [password]
  }
}

export function withoutSecrets(
  text: string,
  env: Record<string, string | undefined> = process.env
): string {
  let clean = text
  for (const [name, value] of Object.entries(env)) {
    if (!value || !SECRET_NAMES.test(name)) continue
    // A key that spans lines can turn up one line at a time.
    for (const part of [
      value,
      ...value.split(/\r?\n/),
      ...passwordsIn(value),
      // The number alone too: S3 quotes it in an ARN next to the bucket.
      ...(name === "DOCUMENTS_BUCKET" ? accountsInName(value) : []),
    ])
      if (part.trim().length >= SHORTEST_SECRET)
        clean = clean.split(part).join("[hidden]")
  }
  return hideArnAccounts(clean, "[hidden]")
}

/** JSON without a secret in any of its texts. */
export const toJson = (body: unknown): string =>
  JSON.stringify(body, (_key, value: unknown) =>
    typeof value === "string" ? withoutSecrets(value) : value
  )
