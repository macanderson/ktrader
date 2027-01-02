/**
 * What the bot saves for studies of how orders fill, and nothing in the app reads:
 * `bot/<owner>/study/<yyyy-mm-dd>/<hh-mm-ss.mmm>.jsonl`, in UTC. One line of JSON for each
 * `StudyLine` of `packages/core/src/records/study-log.ts`, which says what every field is, its
 * unit and whose clock it is on.
 *
 * A file is written once and never changed or removed. Its name is when it was saved: a line
 * is up to five minutes older, and an order as old as the time it was out. So readers of a day
 * look into the next one too, as `readStudyLog` does.
 *
 * A bot from before this has no such folder. Then nobody knows, which is not "nothing happened".
 */
import type { StudyLine } from "@ktrader/core/records/study-log"

import type { DocumentStore } from "./blob"
import { botFolder } from "./bot-owner"
import type { BotOwner } from "./bot-owner"

const DAY = 86_400_000
/** Files that are read at the same time. */
const AT_ONCE = 20

const studyOf = (owner: BotOwner): string => `${botFolder(owner)}study/`

/** The file that is saved at this moment. */
export function studyFileOf(owner: BotOwner, savedTs: number): string {
  const [day = "", time = ""] = new Date(savedTs).toISOString().split("T")
  return `${studyOf(owner)}${day}/${time.slice(0, -1).replaceAll(":", "-")}.jsonl`
}

async function namesIn(
  store: DocumentStore,
  prefix: string
): Promise<string[]> {
  const names: string[] = []
  for (let next: string | null = null; ;) {
    const page = await store.list(prefix, next)
    names.push(...page.documents.map(({ name }) => name))
    next = page.next
    if (next === null) return names
  }
}

/** Every kind has these two. What a newer bot adds stays in the line. */
function lineOf(text: string): StudyLine | null {
  try {
    const line: unknown = JSON.parse(text)
    return typeof line === "object" &&
      line !== null &&
      "kind" in line &&
      "ts" in line &&
      typeof line.ts === "number"
      ? (line as StudyLine)
      : null
  } catch {
    return null
  }
}

/** The lines whose `ts` is from `fromTs` until just before `toTs`, in the order they were saved. A damaged line is left out. */
export async function readStudyLog(
  store: DocumentStore,
  owner: BotOwner,
  { fromTs, toTs }: { fromTs: number; toTs: number }
): Promise<StudyLine[]> {
  const names: string[] = []
  const first = Math.floor(fromTs / DAY) * DAY
  for (let day = first; day < toTs + DAY; day += DAY) {
    const name = new Date(day).toISOString().slice(0, 10)
    names.push(...(await namesIn(store, `${studyOf(owner)}${name}/`)))
  }
  const lines: StudyLine[] = []
  for (let at = 0; at < names.length; at += AT_ONCE) {
    const read = await Promise.all(
      names.slice(at, at + AT_ONCE).map((name) => store.read(name))
    )
    for (const file of read)
      for (const text of new TextDecoder().decode(file?.body).split("\n")) {
        const line = lineOf(text)
        if (line && line.ts >= fromTs && line.ts < toTs) lines.push(line)
      }
  }
  return lines
}
