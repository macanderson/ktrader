/**
 * The stream's settings. All of them come from the environment, the secrets too:
 * nothing is read from a file and nothing is written down.
 */
import { createPublicKey } from "node:crypto"
import type { KeyObject } from "node:crypto"

export type Env = Readonly<Record<string, string | undefined>>

export interface Config {
  databaseUrl: string
  valkeyUrl: string
  valkeyPassword: string | null
  /** Checks the tokens that the web app signs. The stream cannot make one. */
  tokenKey: KeyObject
  port: number
}

/** The settings are wrong. The message lists every problem and what to set. */
export class ConfigError extends Error {
  override readonly name = "ConfigError"
}

const DEFAULT_PORT = 8_080
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"]

export function readConfig(env: Env): Config {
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

  let tokenKey: KeyObject | null = null
  try {
    tokenKey = readPublicKey(env.STREAM_TOKEN_PUBLIC_KEY)
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error
    problems.push(`STREAM_TOKEN_PUBLIC_KEY ${error.message}`)
  }

  const portText = env.STREAM_PORT?.trim() ?? ""
  const port = portText === "" ? DEFAULT_PORT : Number(portText)
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    problems.push(
      `STREAM_PORT is ${JSON.stringify(portText)}. Set it to a port from 1 to 65535, or leave it out for ${DEFAULT_PORT}.`
    )

  if (problems.length > 0 || !tokenKey)
    throw new ConfigError(
      `The stream cannot start. Its settings are missing or wrong:\n${problems.map((problem) => `- ${problem}`).join("\n")}`
    )
  return { databaseUrl, valkeyUrl, valkeyPassword, tokenKey, port }
}

/** The error's message continues a sentence that starts with the name of the setting. */
function readPublicKey(setting: string | undefined): KeyObject {
  // Some places that keep settings turn line breaks into the two characters \n.
  const pem = setting?.trim().replaceAll("\\n", "\n") ?? ""
  if (pem === "")
    throw new ConfigError(
      "is not set. Set it to the public half of the web app's Ed25519 key, in PEM form."
    )
  // Node.js would take a private key too and work out the public one.
  if (pem.includes("PRIVATE KEY"))
    throw new ConfigError(
      "holds a private key. Only the web app may have that one. Set the public half here."
    )
  let key: KeyObject
  try {
    key = createPublicKey(pem)
  } catch {
    throw new ConfigError(
      "could not be read. Set it to a public Ed25519 key in PEM form."
    )
  }
  if (key.asymmetricKeyType !== "ed25519")
    throw new ConfigError("is not an Ed25519 key.")
  return key
}
