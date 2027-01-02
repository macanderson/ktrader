/** The settings of the scanner, all from the environment: see README.md. */
import { credentialsFrom, type KalshiCredentials } from "@ktrader/kalshi/sign"

import type { Limits } from "./choose"

export class ConfigError extends Error {
  override readonly name = "ConfigError"
}

export interface Config {
  credentials: KalshiCredentials
  limits: Limits
  /** Between two readings of the whole list of open contracts. */
  listEveryMs: number
  /** Between two pages of that list. */
  pageEveryMs: number
}

function numberFrom(
  env: Record<string, string | undefined>,
  name: string,
  usual: number,
  most: number
): number {
  const text = env[name]?.trim()
  if (!text) return usual
  const value = Number(text)
  if (!Number.isInteger(value) || value < 0 || value > most)
    throw new ConfigError(
      `${name} is ${JSON.stringify(text)}. Set it to a whole number from 0 to ${String(most)}, or leave it out for ${String(usual)}.`
    )
  return value
}

/** Apart from `readConfig`, for a program that reads public lists alone and has no key. */
export const readLimits = (
  env: Record<string, string | undefined>
): Limits => ({
  books: numberFrom(env, "GAP_SCAN_BOOKS", 12_000, 100_000),
  guesses: numberFrom(env, "GAP_SCAN_GUESSED_BOOKS", 2_000, 100_000),
})

export function readConfig(env: Record<string, string | undefined>): Config {
  const credentials = credentialsFrom(
    env.KALSHI_API_KEY_ID,
    env.KALSHI_PRIVATE_KEY
  )
  if (!credentials)
    throw new ConfigError(
      "KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY are not set. Kalshi sends order books only to somebody with a key. Reading is enough."
    )
  return {
    credentials,
    limits: readLimits(env),
    listEveryMs: numberFrom(env, "GAP_SCAN_LIST_MINUTES", 10, 1_440) * 60_000,
    pageEveryMs: 1_000,
  }
}
