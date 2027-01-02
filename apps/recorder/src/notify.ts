/**
 * Sends the nightly line to the owner: into a status file on this machine and,
 * when a webhook is set, there as JSON. The line is checked first. It must
 * never carry a key, a webhook address or anything about a market.
 */
import { readFileSync } from "node:fs"
import { appendFile, mkdir, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { SECOND } from "./format"
import { reasonOf, sentence } from "./log"
import type { Log } from "./log"
import { forbiddenIn } from "./sources"

export interface NotifyOptions {
  /** Where the line is kept on this machine. */
  statusDir: string
  /** The webhook. Null to only write the file. */
  url: string | null
  /** Set for ntfy: the topic to publish to. Without it the body is Slack's. */
  topic: string | null
  /** Texts that must never be sent: the key ID, the webhook address, the store's token. */
  secrets: readonly string[]
  fetch: typeof globalThis.fetch
  sleep: (ms: number) => Promise<void>
  now: () => number
  log: Log
}

export interface Sent {
  /** The line as it was written and sent. */
  line: string
  /** True when the webhook took it. Null when there is no webhook. */
  posted: boolean | null
}

const LATEST = "nightly.txt"
const TRIES = 3
const TIMEOUT = 10 * SECOND
/** A market's ticker, such as KXBTC15M-26DEC281515-15. A family's name alone is fine. */
const TICKER = /\bKX[A-Z0-9]+-[A-Z0-9]/

/** Why a line may not be sent. Null when it may. */
export function unsafeIn(
  line: string,
  secrets: readonly string[]
): string | null {
  if (secrets.some((secret) => secret.length >= 4 && line.includes(secret)))
    return "it holds a secret"
  if (TICKER.test(line)) return "it names a market"
  if (/\$\s?\d|\d\s?(USD|cents?)\b/i.test(line)) return "it holds a price"
  if (forbiddenIn(line) !== null) return "it names an exchange we never use"
  return line.includes("\n") ? "it is more than one line" : null
}

/** The body for the webhook: ntfy's when a topic is set, otherwise Slack's. */
export const bodyFor = (line: string, topic: string | null): object =>
  topic === null
    ? { text: line }
    : { topic, title: "ktrader recorder", message: line }

/** The line of the last check and its day, so that a restart does not forget them. Null when there is none. */
export function readNightlyLine(
  statusDir: string
): { day: string; line: string } | null {
  try {
    const line = readFileSync(join(statusDir, LATEST), "utf8").trimEnd()
    const day = /^ktrader recorder (\d{4}-\d\d-\d\d): /.exec(line)?.[1]
    return day === undefined ? null : { day, line }
  } catch {
    return null
  }
}

export async function sendLine(
  text: string,
  options: NotifyOptions
): Promise<Sent> {
  const { statusDir, url, topic, log, now } = options
  const unsafe = unsafeIn(text, options.secrets)
  if (unsafe !== null)
    log("error", `The nightly line was not sent, because ${unsafe}.`)
  const line =
    unsafe === null
      ? text
      : "ktrader recorder: the nightly check ran, but its line could not be sent safely. Read the report next to the day's files."

  await mkdir(statusDir, { recursive: true })
  const latest = join(statusDir, LATEST)
  await writeFile(`${latest}.tmp`, `${line}\n`)
  await rename(`${latest}.tmp`, latest)
  await appendFile(
    join(statusDir, "nightly.log"),
    `${new Date(now()).toISOString()} ${line}\n`
  )
  if (url === null) return { line, posted: null }

  // The address can hold a token, so only its host is ever named.
  const host = new URL(url).host
  for (let attempt = 1; ; attempt++) {
    let problem: string
    try {
      const response = await options.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(bodyFor(line, topic)),
        signal: AbortSignal.timeout(TIMEOUT),
      })
      if (response.ok) return { line, posted: true }
      problem = `it answered ${response.status}`
    } catch (error) {
      problem = reasonOf(error).replaceAll(url, host)
    }
    if (attempt >= TRIES) {
      log(
        "warn",
        `The nightly line could not be sent to ${host}: ${sentence(problem)} It is in ${latest}. Check RECORDER_NOTIFY_URL.`
      )
      return { line, posted: false }
    }
    await options.sleep(2 * SECOND * 4 ** (attempt - 1))
  }
}
