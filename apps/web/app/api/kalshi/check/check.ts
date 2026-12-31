/**
 * Tells the owner whether the saved Kalshi key works from this deployment.
 * Asks first whether the person may see live prices, then borrows the key from
 * the vault for the length of the check. The answer holds facts about the
 * connection, never any part of the key.
 */
import { can, environmentVault, getViewer } from "@ktrader/db/viewer"
import type { CredentialVault, Viewer } from "@ktrader/db/viewer"
import { checkConnection, type ConnectionReport } from "@ktrader/kalshi/check"
import { CredentialError, credentialsFrom } from "@ktrader/kalshi/sign"
import type { KalshiCredentials } from "@ktrader/kalshi/sign"

import { logError } from "../../../../server/log"

export interface CheckParts {
  viewer(): Promise<Viewer>
  vault: CredentialVault
  /** Tries the key against Kalshi. */
  connect(credentials: KalshiCredentials): Promise<ConnectionReport>
  /** Which deployment answers. */
  where: { region: string; environment: string }
}

export type CheckAnswer = CheckParts["where"] &
  (
    | { key: "missing"; problem: string }
    | { key: "unreadable"; entry: string; problem: string }
    /** `key` is the kind of key, for example "ed25519". `entry` is where the vault keeps it. */
    | ({ key: string; entry: string } & ConnectionReport)
  )

const HEADERS = { "Cache-Control": "no-store" }

const NO_KEY =
  "No Kalshi key for live prices is saved. Add the key ID and the private key to this deployment, then deploy it again."
const NOT_COMPLETED = "The check could not be completed. Try again in a minute."

export function createCheck({
  viewer,
  vault,
  connect,
  where,
}: CheckParts): () => Promise<Response> {
  const answer = (body: CheckAnswer, status = 200): Response =>
    Response.json(body, { status, headers: HEADERS })
  const missing = (): Response =>
    answer({ ...where, key: "missing", problem: NO_KEY }, 503)

  return async () => {
    const who = await viewer()
    if (!can(who, "live"))
      return new Response(null, { status: 403, headers: HEADERS })
    // The key for market data. One that may trade is never asked for.
    const handle = await vault.find(who, "read")
    if (!handle) return missing()
    const entry = handle.vaultEntry
    try {
      // The key is only in reach inside this call. What comes out of it are facts about the connection.
      const report = await vault.open(handle, async ({ keyId, privateKey }) => {
        const credentials = credentialsFrom(keyId, privateKey)
        if (!credentials) return null
        const kind = credentials.privateKey.asymmetricKeyType ?? "unknown"
        return { key: kind, ...(await connect(credentials)) }
      })
      return report ? answer({ ...where, entry, ...report }) : missing()
    } catch (error) {
      logError("checking the Kalshi key", error)
      // Anything but our own error could carry details that do not belong in an answer.
      const problem =
        error instanceof CredentialError ? error.message : NOT_COMPLETED
      return answer({ ...where, key: "unreadable", entry, problem }, 500)
    }
  }
}

/** Only the image of our own server names its commit, so that is production too. */
export const whereDeployed = (
  env: Readonly<Record<string, string | undefined>>
): CheckParts["where"] =>
  env.KTRADER_COMMIT
    ? { region: env.AWS_REGION ?? "aws", environment: "production" }
    : {
        region: env.VERCEL_REGION ?? "local",
        environment: env.VERCEL_ENV ?? "local",
      }

/** The check with this deployment's own key. */
export const deployedCheck = (): Promise<Response> =>
  createCheck({
    viewer: getViewer,
    vault: environmentVault(),
    connect: (credentials) => checkConnection(credentials),
    where: whereDeployed(process.env),
  })()
