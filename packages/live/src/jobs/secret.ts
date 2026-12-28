/**
 * Who may start a scheduled job. Vercel sends `Authorization: Bearer <secret>`
 * with every call it makes on a schedule, and nobody else knows the secret.
 */
import { createHash, timingSafeEqual } from "node:crypto"

export type SecretCheck =
  | "ok"
  /** `CRON_SECRET` is not set, so nobody can be let in. */
  | "not_set"
  | "wrong"

const digest = (text: string): Buffer =>
  createHash("sha256").update(text).digest()

/**
 * Compares the header with the secret. Both are hashed first, so the comparison
 * takes the same time whatever was sent, and says nothing about the length.
 */
export function checkSecret(
  header: string | null,
  secret: string | undefined
): SecretCheck {
  const wanted = secret?.trim()
  if (!wanted) return "not_set"
  const isSame = timingSafeEqual(
    digest(header ?? ""),
    digest(`Bearer ${wanted}`)
  )
  return isSame ? "ok" : "wrong"
}
