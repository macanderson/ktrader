/**
 * The recorder's settings. All of them come from the environment, the secrets
 * too: nothing is read from a file and nothing is written down.
 */
import { credentialsFrom, CredentialError } from "@ktrader/kalshi/sign"
import type { KalshiCredentials } from "@ktrader/kalshi/sign"

import { COINS, FAMILIES, INDEX_COINS, INDEX_IDS } from "./families"
import type { Coin } from "./families"
import { hourStart, isHourName, MINUTE, SECOND } from "./format"
import { forbiddenIn } from "./sources"
import { openStore, StoreSettingError } from "./open-store"
import type { FileStore } from "./stores"

export type Env = Readonly<Record<string, string | undefined>>

export interface Config {
  credentials: KalshiCredentials
  /** The write-ahead files, finished hours that wait to be copied, the lock and the status files. */
  dataDir: string
  primary: FileStore
  /** Null when the owner chose "none". */
  second: FileStore | null
  families: string[]
  /**
   * The first hour (UTC) that goes to the stores, such as "2026-12-30T00". Hours
   * before it are recorded and thrown away. For taking over from another
   * recorder at the turn of a day, without a gap and without two files for one
   * hour. Null to keep every hour.
   */
  copyFrom: string | null
  /** Where the health report also goes once a minute. The web app reads it from the Blob store. Null for nowhere. */
  healthStore: FileStore | null
  /** Families the nightly check saves minute prices and results of without recording them live. */
  extraFamilies: string[]
  /** The coins whose prices on the exchanges are recorded. */
  coins: readonly Coin[]
  /** Kalshi's name for each coin's official index. */
  indexIds: Record<string, string>
  flushMs: number
  /** Below this much free disk the recorder stops recording. */
  minFreeBytes: number
  /** Below this much free disk health warns. */
  lowFreeBytes: number
  verifyMs: number
  listMs: number
  /** The hour (UTC) at which the day before is checked. */
  nightlyUtcHour: number
  notifyUrl: string | null
  notifyTopic: string | null
  /** 0 for no health endpoint. */
  healthPort: number
  restPerSecond: number
  /** Texts that must never show up in a line that leaves this machine. */
  secrets: string[]
}

/** The settings are wrong. The message lists every problem and what to set. */
export class ConfigError extends Error {
  override readonly name = "ConfigError"
}

const MB = 1024 * 1024

export function readConfig(env: Env): Config {
  const problems: string[] = []
  const attempt = <T>(read: () => T, fallback: T): T => {
    try {
      return read()
    } catch (error) {
      if (error instanceof ProblemError || error instanceof StoreSettingError) {
        problems.push(error.message)
        return fallback
      }
      throw error
    }
  }
  const number = (
    name: string,
    fallback: number,
    least: number,
    most: number
  ): number =>
    attempt(() => {
      const text = env[name]?.trim() ?? ""
      if (text === "") return fallback
      const value = Number(text)
      if (!Number.isFinite(value) || value < least || value > most)
        throw new ProblemError(
          `${name} is ${JSON.stringify(text)}. Set it to a number from ${least} to ${most}, or leave it out for ${fallback}.`
        )
      return value
    }, fallback)
  const names = (name: string, fallback: readonly string[]): string[] =>
    attempt(() => {
      const text = env[name]?.trim()
      if (text === undefined) return [...fallback]
      const list = text.split(",").flatMap((one) => one.trim() || [])
      const wrong = list.find((one) => !/^[A-Z0-9]+$/.test(one))
      if (wrong !== undefined)
        throw new ProblemError(
          `${name} holds ${JSON.stringify(wrong)}, which is not the name of a contract family. Write names such as KXBTC15M, with commas between them.`
        )
      return [...new Set(list)]
    }, [])

  const credentials = attempt(() => {
    let found: KalshiCredentials | null
    try {
      found = credentialsFrom(env.KALSHI_API_KEY_ID, env.KALSHI_PRIVATE_KEY)
    } catch (error) {
      if (!(error instanceof CredentialError)) throw error
      // Says which setting is wrong. The key itself is never shown.
      throw new ProblemError(
        `KALSHI_API_KEY_ID or KALSHI_PRIVATE_KEY cannot be used. ${error.message}`
      )
    }
    if (!found)
      throw new ProblemError(
        "KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY are not set. Make a read-only API key in Kalshi's account settings and set both."
      )
    return found
  }, null)

  const dataDir = env.RECORDER_DATA_DIR?.trim() || "/var/lib/ktrader-recorder"
  if (!dataDir.startsWith("/"))
    problems.push(
      `RECORDER_DATA_DIR is ${JSON.stringify(dataDir)}. Set it to a full path, such as /var/lib/ktrader-recorder.`
    )
  const primary = attempt(
    () => openStore(env.RECORDER_PRIMARY, "RECORDER_PRIMARY", env),
    null
  )
  const second = attempt(
    () => openStore(env.RECORDER_SECOND_COPY, "RECORDER_SECOND_COPY", env),
    null
  )
  if (primary === null && env.RECORDER_PRIMARY?.trim() === "none")
    problems.push(
      'RECORDER_PRIMARY is "none". The recorder needs a place to keep its files: set it to "folder:/a/mounted/disk", to "blob" or to "s3:bucket/folder".'
    )
  // The labels, not the settings: "folder:/mnt/a/" is the place "folder:/mnt/a" is.
  if (primary && primary.kind !== "memory" && primary.label === second?.label)
    problems.push(
      "RECORDER_PRIMARY and RECORDER_SECOND_COPY name the same place, which would be one copy. Give the second copy a place of its own."
    )

  const healthStore = attempt(() => {
    if (env.RECORDER_HEALTH_STORE?.trim())
      return openStore(env.RECORDER_HEALTH_STORE, "RECORDER_HEALTH_STORE", env)
    // Somebody who can read a folder can read the health file next to it.
    return primary?.kind === "folder" ? null : primary
  }, null)

  const indexIds = attempt(() => {
    const text = env.RECORDER_INDEX_IDS?.trim() ?? ""
    if (text === "") return { ...INDEX_IDS }
    const pairs = text.split(",").map((pair) => pair.trim().split("="))
    const wrong = pairs.find(
      ([coin, id, more]) =>
        !INDEX_COINS.some((known) => known === coin) ||
        !id ||
        more !== undefined
    )
    if (wrong)
      throw new ProblemError(
        `RECORDER_INDEX_IDS holds ${JSON.stringify(wrong.join("="))}. Write it like BTC=BRTI,ETH=ETHUSD_RTI with the coins ${INDEX_COINS.join(", ")}.`
      )
    return Object.fromEntries(pairs) as Record<string, string>
  }, {})

  const notifyUrl = attempt(() => {
    const text = env.RECORDER_NOTIFY_URL?.trim() ?? ""
    if (text === "") return null
    if (!URL.canParse(text) || !/^https?:$/.test(new URL(text).protocol))
      throw new ProblemError(
        "RECORDER_NOTIFY_URL is not a web address. Set it to the webhook that should get the nightly line, or leave it out."
      )
    return text
  }, null)

  const copyFrom = attempt(() => {
    const text = env.RECORDER_COPY_FROM?.trim() ?? ""
    if (text === "") return null
    if (!isHourName(text) || Number.isNaN(hourStart(text)))
      throw new ProblemError(
        `RECORDER_COPY_FROM is ${JSON.stringify(text)}. Set it to an hour in UTC, such as 2026-12-30T00, or leave it out to keep every hour.`
      )
    return text
  }, null)

  const families = names("RECORDER_FAMILIES", FAMILIES)
  if (families.length === 0)
    problems.push(
      "RECORDER_FAMILIES is empty. Leave it out to record the usual families."
    )
  const config = {
    dataDir,
    families,
    extraFamilies: names("RECORDER_NIGHTLY_EXTRA_FAMILIES", []).filter(
      (family) => !families.includes(family)
    ),
    copyFrom,
    healthStore,
    coins: COINS,
    indexIds,
    flushMs: number("RECORDER_FLUSH_MS", 200, 10, 5_000),
    minFreeBytes: number("RECORDER_MIN_FREE_MB", 1_024, 16, 1e9) * MB,
    // About three hours of recording that is not compressed.
    lowFreeBytes: number("RECORDER_LOW_FREE_MB", 20_480, 16, 1e9) * MB,
    verifyMs: number("RECORDER_VERIFY_SECONDS", 300, 0, 86_400) * SECOND,
    listMs: 5 * MINUTE,
    nightlyUtcHour: Math.floor(number("RECORDER_NIGHTLY_UTC_HOUR", 6, 0, 23)),
    notifyUrl,
    notifyTopic: env.RECORDER_NOTIFY_TOPIC?.trim() || null,
    healthPort: Math.floor(number("RECORDER_HEALTH_PORT", 8787, 0, 65_535)),
    restPerSecond: number("RECORDER_REST_TOKENS_PER_SECOND", 30, 5, 40),
    secrets: [
      env.KALSHI_API_KEY_ID,
      env.BLOB_READ_WRITE_TOKEN,
      env.RECORDER_NOTIFY_URL,
    ].flatMap((secret) => secret?.trim() || []),
  }
  // Belt and braces: a setting can never point the recorder at a source it may not use.
  for (const [name, value] of Object.entries(env)) {
    const forbidden = name.startsWith("RECORDER_") && forbiddenIn(value ?? "")
    if (forbidden)
      problems.push(
        `${name} names ${forbidden}, which must never be recorded. Remove it.`
      )
  }

  if (problems.length > 0 || !credentials || !primary)
    throw new ConfigError(
      `The recorder cannot start.\n${problems.map((problem) => `- ${problem}`).join("\n")}`
    )
  return { ...config, credentials, primary, second }
}

class ProblemError extends Error {}
