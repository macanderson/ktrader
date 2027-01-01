/**
 * One log of everything that was changed about the trading, newest first: what `changes_list`
 * answers and the Research page shows. It joins four records and keeps none of its own:
 *
 * - what agents did through a capability (`store.ts`),
 * - the commands that a person gave a bot (`app/api/bot/audit.ts`),
 * - what a person changed on the list of bots (`app/api/bots/list-log.ts`),
 * - the strategy versions that were published (`app/strategies/published.ts`).
 *
 * A command of an agent stands in the first record and in the second or third one. It is
 * taken from the first, which says more. Lines from before `by` was written down are older
 * than the first record, so none of them is in both.
 */
import { type Approval, stateAt } from "@ktrader/capabilities/approval"
import {
  CAPABILITIES,
  type CapabilityName,
  isCapabilityName,
} from "@ktrader/capabilities/registry"
import { type ListedBot, OLD_BOTS } from "@ktrader/core/bots/list"
import {
  STRATEGY_VERSIONS,
  versionName,
  type CatalogVersion,
} from "@ktrader/core/strategy/catalog"
import {
  type DocumentStore,
  ownerOfBot,
  type Page,
  type Position,
  readBotList,
  readCursor,
  toPage,
  type Viewer,
} from "@ktrader/db"

import { readCommands } from "../../app/api/bot/audit"
import { type ListLogEntry, readListChanges } from "../../app/api/bots/list-log"
import type { CommandEntry } from "../../app/bot/api"
import { commandWords } from "../../app/bot/words"
import { PUBLISHED } from "../../app/strategies/published"
import { logError } from "../log"

import { givenBy } from "./given-commands"
import { type Readers, yes } from "./handler"
import { at } from "./plain"
import { newestChanges } from "./store"

/** Who reads. Whoever comes in through a capability is an agent. */
export type LogReader = "agent" | "person"

export interface LoggedChange {
  /** Made of the record it is from and its id there, so no two are the same. */
  id: string
  ts: number
  /** What was done, in a few words. */
  what: string
  /** More about it, in a sentence. Null when `what` says it all. */
  about: string | null
  details: { label: string; value: string }[]
  /** Who or what did it, in words. */
  by: string
  /** The bot it is about. Null for none, for several, and for one that is not on the list. */
  bot: { id: string; name: string } | null
  /** `unknown`: it may or may not have been made, because the answer got lost. */
  state: "done" | "not_done" | "unknown"
  /** What came of it at once, in words. Null when nobody wrote it down. */
  outcome: string | null
}

export interface ChangeLog {
  page: Page<LoggedChange>
  /** What is missing from the page, and what to do about it. */
  problems: string[]
}

/** They are on the list of experiments already, which says more about each. */
const ELSEWHERE: ReadonlySet<string> = new Set<CapabilityName>([
  "experiment_register",
  "experiment_record_result",
])

/**
 * A look at the locked weeks leaves its numbers in its outcome, and those weeks can hold days
 * that are shut for agents (the owner's decision of 1 January 2027). `backtest_result` has
 * the answer of a run and decides who gets it.
 */
const LOOK: CapabilityName = "backtest_look"
const LOOK_WORDS = "Read it with backtest_result."

const byAgent = (
  one: Approval,
  { now, bots, reader }: { now: number; bots: Bots; reader: LogReader }
): LoggedChange => {
  const state = stateAt(one, now)
  const { bot } = one.input
  return {
    id: `agent/${one.id}`,
    ts: one.askedTs,
    what: isCapabilityName(one.capability)
      ? CAPABILITIES[one.capability].title
      : one.capability,
    about: one.summary,
    details: one.details,
    by: givenBy(one.via),
    bot: typeof bot === "string" ? namedBot(bots, bot) : null,
    state:
      state === "done" ? "done" : state === "running" ? "unknown" : "not_done",
    outcome:
      reader === "agent" && one.capability === LOOK && one.outcome !== null
        ? LOOK_WORDS
        : one.outcome,
  }
}

const byCommand = (entry: CommandEntry, bot: ListedBot): LoggedChange => {
  const { title, detail } = commandWords(entry)
  return {
    id: `bot/${bot.id}/${entry.id}`,
    ts: entry.ts,
    what: title,
    about: null,
    details: [],
    by: givenBy(entry.by),
    bot: { id: bot.id, name: bot.name },
    state:
      entry.outcome?.kind === "done"
        ? "done"
        : entry.outcome?.kind === "refused"
          ? "not_done"
          : "unknown",
    outcome: detail,
  }
}

const byList = ({ id, ts, by, what, outcome }: ListLogEntry): LoggedChange => ({
  id: `list/${id}`,
  ts,
  what,
  about: null,
  details: [],
  by: givenBy(by),
  bot: null,
  state:
    outcome === null ? "unknown" : outcome === "Done." ? "done" : "not_done",
  outcome,
})

const byPublishing = (
  version: CatalogVersion,
  published: string
): LoggedChange => ({
  id: `version/${version.id}`,
  ts: Date.parse(published),
  what: `Publish ${versionName(version)}`,
  about: version.note,
  details: [],
  by: "a new version of ktrader",
  bot: null,
  state: "done",
  outcome: null,
})

type Bots = readonly ListedBot[]

const namedBot = (bots: Bots, id: string): LoggedChange["bot"] => {
  const bot = bots.find((one) => one.id === id)
  return bot ? { id, name: bot.name } : null
}

/** A command or a list change that no agent made, or that is from before anybody wrote down who did. */
const notByAgent = ({ by }: { by?: string }): boolean =>
  by === undefined || by === "page"

export const byPosition = (a: Position, b: Position): number =>
  b.ts - a.ts || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

/** One record has never had this many entries in the same millisecond. */
const AT_ONE_MOMENT = 20

const MISSING =
  "File storage did not answer, so some changes are missing here. Load them again in a minute."
const damagedWords = (what: string): string =>
  `${what} cannot be read, so its changes are missing here. Its file in file storage is damaged.`

/** One page of the log. A record that cannot be read is said in `problems`, and the others are shown. */
export async function readChangeLog(
  { before, most }: { before: string | null; most: number },
  {
    store,
    viewer,
    now,
    reader,
  }: { store: DocumentStore; viewer: Viewer; now: number; reader: LogReader }
): Promise<ChangeLog> {
  const cursor = readCursor(before)
  const problems = new Set<string>()
  const isOlder = (one: LoggedChange): boolean =>
    cursor === null || byPosition(cursor, one) < 0
  // Each record gives the entries up to the cursor's moment. Those of that very moment that
  // were shown already are taken out after that, so there has to be room for them.
  const until = cursor?.ts ?? Infinity
  const room = most + 1 + AT_ONE_MOMENT
  const orProblem =
    (doing: string) =>
    (error: unknown): null => {
      logError(doing, error)
      problems.add(MISSING)
      return null
    }

  const list = await readBotList(store, viewer).then((read) => {
    if (read === null) problems.add(damagedWords("The list of bots"))
    return read
  }, orProblem("reading the list of bots"))
  const bots: Bots = list?.bots ?? OLD_BOTS

  const agents = newestChanges(store, viewer, {
    until,
    most: room,
    keep: ({ capability }) => !ELSEWHERE.has(capability),
  }).then(
    (found) => found.map((one) => byAgent(one, { now, bots, reader })),
    orProblem("reading the changes by agents")
  )
  const commands = bots.map(async (bot) => {
    const read = await readCommands(store, ownerOfBot(viewer, bot), room, {
      until,
      keep: notByAgent,
    }).catch(orProblem(`reading the commands of the bot ${bot.id}`))
    if (read?.state === "damaged")
      problems.add(damagedWords(`A month of commands of ${bot.name}`))
    return read?.state === "ready"
      ? read.entries.map((entry) => byCommand(entry, bot))
      : []
  })
  const onList = readListChanges(store, viewer, room, {
    until,
    keep: notByAgent,
  }).then((read) => {
    if (read.state === "unreachable") problems.add(MISSING)
    if (read.state === "damaged")
      problems.add(damagedWords("A month of changes of the list of bots"))
    return read.state === "ready" ? read.entries.map(byList) : []
  })
  const versions = STRATEGY_VERSIONS.flatMap((version) => {
    const published = PUBLISHED[version.id]
    return published === undefined ? [] : [byPublishing(version, published)]
  })

  const found = [
    versions,
    (await agents) ?? [],
    await onList,
    ...(await Promise.all(commands)),
  ]
    .flat()
    .filter(isOlder)
    .sort(byPosition)
  return {
    page: toPage(found.slice(0, most + 1), most, ({ ts, id }) => ({ ts, id })),
    problems: [...problems],
  }
}

export const changeReaders: Pick<Readers, "changes_list"> = {
  async changes_list({ before, most }, { viewer, tools }) {
    const { page, problems } = await readChangeLog(
      { before, most },
      { store: tools.store, viewer, now: tools.now(), reader: "agent" }
    )
    // The changes come last: a model is given the beginning of a long answer only (`forModel`).
    return yes({
      older: page.next,
      problems,
      changes: page.rows.map(({ ts, id: _, ...told }) => ({
        time: at(ts),
        ...told,
      })),
    })
  },
}
