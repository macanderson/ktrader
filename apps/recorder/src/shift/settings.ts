/**
 * What a shift records, read from the same settings the recorder on a server
 * reads. A setting that cannot be used never stops a job: the usual value is
 * taken and a sentence says so. The one exception is a setting that names an
 * exchange this project may not use: then nothing is recorded.
 */
import { COINS, FIRST_FAMILIES, INDEX_IDS } from "../families"
import type { Coin } from "../families"
import { MINUTE, SECOND } from "../format"
import { forbiddenIn } from "../sources"

export type Env = Readonly<Record<string, string | undefined>>

export interface ShiftSettings {
  families: string[]
  /** Families the nightly check saves minute prices and results of without recording them live. */
  extraFamilies: string[]
  coins: readonly Coin[]
  /** Kalshi's name for each coin's official index. */
  indexIds: Record<string, string>
  /** "kraken:BTC" and so on: every exchange and coin whose prices are recorded. */
  spot: string[]
  verifyMs: number
  listMs: number
  notifyUrl: string | null
  notifyTopic: string | null
  /** Settings that could not be used, one sentence each. */
  problems: string[]
  /** Set when a setting names an exchange that must never be recorded. Nothing is recorded then. */
  forbidden: string | null
}

export function readShiftSettings(env: Env): ShiftSettings {
  const problems: string[] = []
  const names = (name: string, fallback: readonly string[]): string[] => {
    const text = env[name]?.trim()
    if (text === undefined || text === "") return [...fallback]
    const list = text.split(",").flatMap((one) => one.trim() || [])
    const wrong = list.find((one) => !/^[A-Z0-9]+$/.test(one))
    if (wrong === undefined) return [...new Set(list)]
    problems.push(
      `${name} holds ${JSON.stringify(wrong)}, which is not the name of a contract family. Write names such as KXBTC15M, with commas between them. The usual families are recorded until it is fixed.`
    )
    return [...fallback]
  }
  const families = names("RECORDER_FAMILIES", FIRST_FAMILIES)

  let indexIds: Record<string, string> = Object.fromEntries(
    COINS.map((coin) => [coin, INDEX_IDS[coin]])
  )
  const ids = env.RECORDER_INDEX_IDS?.trim() ?? ""
  if (ids !== "") {
    const pairs = ids.split(",").map((pair) => pair.trim().split("="))
    const wrong = pairs.find(
      ([coin, id, more]) =>
        !COINS.some((known) => known === coin) || !id || more !== undefined
    )
    if (wrong)
      problems.push(
        `RECORDER_INDEX_IDS holds ${JSON.stringify(wrong.join("="))}. Write it like BTC=BRTI,ETH=ETHUSD_RTI with the coins ${COINS.join(", ")}. The usual names are used until it is fixed.`
      )
    else indexIds = Object.fromEntries(pairs) as Record<string, string>
  }

  let verifyMs = 300 * SECOND
  const verify = env.RECORDER_VERIFY_SECONDS?.trim() ?? ""
  if (verify !== "") {
    const seconds = Number(verify)
    if (Number.isFinite(seconds) && seconds >= 0 && seconds <= 86_400)
      verifyMs = seconds * SECOND
    else
      problems.push(
        `RECORDER_VERIFY_SECONDS is ${JSON.stringify(verify)}. Set it to a number from 0 to 86400, or leave it out for 300.`
      )
  }

  let notifyUrl: string | null = null
  const url = env.RECORDER_NOTIFY_URL?.trim() ?? ""
  if (url !== "") {
    if (URL.canParse(url) && /^https?:$/.test(new URL(url).protocol))
      notifyUrl = url
    else
      problems.push(
        "RECORDER_NOTIFY_URL is not a web address. Set it to the webhook that should get the nightly line, or leave it out."
      )
  }

  // Belt and braces: a setting can never point a shift at a source it may not use.
  let forbidden: string | null = null
  for (const [name, value] of Object.entries(env)) {
    const found = name.startsWith("RECORDER_") && forbiddenIn(value ?? "")
    if (found)
      forbidden ??= `${name} names ${found}, which must never be recorded. Remove it.`
  }

  return {
    families,
    extraFamilies: names("RECORDER_NIGHTLY_EXTRA_FAMILIES", []).filter(
      (family) => !families.includes(family)
    ),
    coins: COINS,
    indexIds,
    spot: ["kraken", "bitstamp"].flatMap((venue) =>
      COINS.map((coin) => `${venue}:${coin}`)
    ),
    verifyMs,
    listMs: 5 * MINUTE,
    notifyUrl,
    notifyTopic: env.RECORDER_NOTIFY_TOPIC?.trim() || null,
    problems,
    forbidden,
  }
}
