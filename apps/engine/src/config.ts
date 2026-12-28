/**
 * The engine's settings. All of them come from the environment, the secrets too:
 * nothing is read from a file and nothing is written down.
 */
import { loadContracts, packageNames } from "@ktrader/contracts/load"
import { ContractPackageError } from "@ktrader/contracts/registry"
import type { Registry } from "@ktrader/contracts/registry"
import { credentialsFrom, CredentialError } from "@ktrader/kalshi/sign"
import type { KalshiCredentials } from "@ktrader/kalshi/sign"

export type Env = Readonly<Record<string, string | undefined>>

export interface Config {
  databaseUrl: string
  valkeyUrl: string
  valkeyPassword: string | null
  /** A key that can only read. The engine has no code path that places an order. */
  credentials: KalshiCredentials
  /** The contract types to run. */
  registry: Registry
}

/** The settings are wrong. The message lists every problem and what to set. */
export class ConfigError extends Error {
  override readonly name = "ConfigError"
}

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"]

/** Loads the packages of contract types too, so that a missing one is on the same list as every other problem. */
export async function readConfig(env: Env): Promise<Config> {
  const problems: string[] = []

  /** Never shows the value: an address can hold a password. */
  const address = (
    name: string,
    what: string,
    isGood: (url: URL) => boolean,
    example: string
  ): string => {
    const text = env[name]?.trim() ?? ""
    if (text === "")
      problems.push(
        `${name} is not set. Set it to ${what}, such as ${example}.`
      )
    else if (!URL.canParse(text) || !isGood(new URL(text)))
      problems.push(
        `${name} is not ${what}. Set it to an address such as ${example}.`
      )
    return text
  }

  const databaseUrl = address(
    "DATABASE_URL",
    "the address of the Postgres database",
    ({ protocol }) => protocol === "postgres:" || protocol === "postgresql:",
    "postgresql://user:password@host/database"
  )
  const valkeyUrl = address(
    "VALKEY_URL",
    "the encrypted address of the Valkey server, without a password",
    // Without encryption the password would cross the network in the open.
    ({ protocol, hostname, username, password }) =>
      username === "" &&
      password === "" &&
      (protocol === "rediss:" ||
        (protocol === "redis:" && LOCAL_HOSTS.includes(hostname))),
    "rediss://host:6379"
  )
  const valkeyPassword = env.VALKEY_AUTH_TOKEN?.trim() || null
  const isLocal =
    URL.canParse(valkeyUrl) && LOCAL_HOSTS.includes(new URL(valkeyUrl).hostname)
  if (valkeyPassword === null && !isLocal)
    problems.push(
      "VALKEY_AUTH_TOKEN is not set. Set it to the password of the Valkey server."
    )

  let credentials: KalshiCredentials | null = null
  try {
    credentials = credentialsFrom(env.KALSHI_API_KEY_ID, env.KALSHI_PRIVATE_KEY)
    if (!credentials)
      problems.push(
        "KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY are not set. Make a read-only API key in Kalshi's account settings and set both."
      )
  } catch (error) {
    if (!(error instanceof CredentialError)) throw error
    // Says which setting is wrong. The key itself is never shown.
    problems.push(
      `KALSHI_API_KEY_ID or KALSHI_PRIVATE_KEY cannot be used. ${error.message}`
    )
  }

  let registry: Registry | null = null
  try {
    registry = await loadContracts(packageNames(env.CONTRACT_PACKAGES))
  } catch (error) {
    if (!(error instanceof ContractPackageError)) throw error
    problems.push(...error.problems)
  }

  if (problems.length > 0 || !credentials || !registry)
    throw new ConfigError(
      `The engine cannot start. Its settings are missing or wrong:\n${problems.map((problem) => `- ${problem}`).join("\n")}`
    )
  return { databaseUrl, valkeyUrl, valkeyPassword, credentials, registry }
}
