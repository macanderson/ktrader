/**
 * One log of everything that was changed about the trading, newest first: what `changes_list`
 * answers and `/lab/changes` shows. It joins four records and keeps none of its own:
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
import { CAPABILITIES, isCapabilityName } from "@ktrader/capabilities/registry"
import { whyOf } from "@ktrader/capabilities/why"
import { type ListedBot, OLD_BOTS } from "@ktrader/core/bots/list"
import {
  STRATEGY_VERSIONS,
  versionName,
  type CatalogVersion,
} from "@ktrader/core/strategy/catalog"
import {
  type Db,
  type DocumentStore,
  isSuperUser,
  ownerOfBot,
  type Page,
  type Position,
  readBotList,
  readCursor,
  toPage,
  type Viewer,
} from "@ktrader/db"
import type { Caller } from "@ktrader/live/jobs/seal"

import { readCommands } from "../../app/api/bot/audit"
import { type ListLogEntry, readListChanges } from "../../app/api/bots/list-log"
import type { CommandEntry } from "../../app/bot/api"
import { commandWords } from "../../app/bot/words"
import { PUBLISHED, type Published } from "../../app/strategies/published"
import { logError } from "../log"

import {
  type Changed,
  type ChangeResult,
  changeResults,
} from "./change-results"
import { agentIdOf, givenBy } from "./given-commands"
import { type Readers, yes } from "./handler"
import { at } from "./plain"
import { changesForAgent, withoutSealedLook } from "./sealed-changes"
import { newestChanges } from "./store"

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
  /** Why it was made. Null when nobody was asked: for a person's click, and for what says it elsewhere. */
  reason: string | null
  /** What was expected of it, in words. Null when nobody said. */
  expected: string | null
  /** The growth a day that was expected after it, in percent. Null without a number. */
  expectedPercentADay: number | null
  /** The id of the experiment it follows from. */
  experiment: string | null
  /** What the bot made in the week after it. Null where nobody said what was expected, for no bot, and within a day of it. */
  since: ChangeResult | null
}

export interface ChangeLog {
  page: Page<LoggedChange>
  /** What is missing from the page, and what to do about it. */
  problems: string[]
}

/** They are on the list of experiments already, which says more about each. */
const isOnExperimentsList = (capability: string): boolean =>
  capability.startsWith("experiment_")

/** For a change that was made before anybody was asked why. Never make a reason up for one. */
export const NO_REASON = "No reason recorded."

const NOT_SAID = {
  reason: null,
  expected: null,
  expectedPercentADay: null,
  experiment: null,
  since: null,
}
const UNRECORDED = { ...NOT_SAID, reason: NO_REASON }

/** Whether a capability asks for the reason of its change today. */
const asksWhy = (name: string): boolean =>
  isCapabilityName(name) && "reason" in CAPABILITIES[name].input.shape

const byAgent = (
  one: Approval,
  { now, bots }: { now: number; bots: Bots }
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
    outcome: one.outcome,
    since: null,
    ...(whyOf(one.input) ?? (asksWhy(one.capability) ? UNRECORDED : NOT_SAID)),
  }
}

/** Nobody knows who gave a line without `by`, so it has no reason. A person gives none with a click. */
const whyBy = (by: string | undefined) =>
  by === undefined ? UNRECORDED : NOT_SAID

const byCommand = (entry: CommandEntry, bot: ListedBot): LoggedChange => {
  const { title, detail } = commandWords(entry)
  return {
    id: `bot/${bot.id}/${entry.id}`,
    ts: entry.ts,
    what: title,
    about: null,
    details: [],
    by: givenBy(entry.by, agentIdOf(entry)),
    bot: { id: bot.id, name: bot.name },
    state:
      entry.outcome?.kind === "done"
        ? "done"
        : entry.outcome?.kind === "refused"
          ? "not_done"
          : "unknown",
    outcome: detail,
    ...whyBy(entry.by),
  }
}

const byList = ({
  id,
  ts,
  by,
  caller,
  what,
  outcome,
}: ListLogEntry): LoggedChange => ({
  id: `list/${id}`,
  ts,
  what,
  about: null,
  details: [],
  by: givenBy(by, agentIdOf({ caller })),
  bot: null,
  state:
    outcome === null ? "unknown" : outcome === "Done." ? "done" : "not_done",
  outcome,
  ...whyBy(by),
})

const byPublishing = (
  version: CatalogVersion,
  { at: published, ...why }: Published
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
  ...UNRECORDED,
  ...why,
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

const NO_RESULTS =
  "The database did not answer, so what came of the changes is missing here. Load them again in a minute."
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
    caller,
    openDb,
  }: {
    store: DocumentStore
    viewer: Viewer
    now: number
    caller: Caller
    openDb: () => Promise<Db | null>
  }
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
    keep: ({ capability }) => !isOnExperimentsList(capability),
  })
    .then((found) =>
      caller === "agent"
        ? changesForAgent(found, { viewer, tools: { openDb } })
        : found.map((one) => withoutSealedLook(one, caller))
    )
    .then(
      (found) => found.map((one) => byAgent(one, { now, bots })),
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
  // Who published what is the super user's alone. Everything else here is the tenant's own.
  const catalog = isSuperUser(viewer) ? STRATEGY_VERSIONS : []
  const versions = catalog.flatMap((version) => {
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
  const page = toPage(found.slice(0, most + 1), most, ({ ts, id }) => ({
    ts,
    id,
  }))
  const rows = await withResults(page.rows, async (changed) => {
    const db = await openDb()
    return db && changeResults(changed, { db, store, viewer, now })
  }).catch((error: unknown) => {
    logError("reading what came of the changes", error)
    problems.add(NO_RESULTS)
    return page.rows
  })
  return { page: { ...page, rows }, problems: [...problems] }

  /** Beside every expectation of a bot what the bot then made. */
  async function withResults(
    changes: LoggedChange[],
    read: (changed: Changed[]) => Promise<(ChangeResult | null)[] | null>
  ): Promise<LoggedChange[]> {
    const asked = changes.flatMap((one) => {
      const bot = bots.find(({ id }) => id === one.bot?.id)
      return bot && one.expected !== null && one.state === "done"
        ? [{ id: one.id, ts: one.ts, bot }]
        : []
    })
    if (asked.length === 0) return changes
    const results = await read(asked)
    return changes.map((one) => ({
      ...one,
      since: results?.[asked.findIndex(({ id }) => id === one.id)] ?? null,
    }))
  }
}

export const changeReaders: Pick<Readers, "changes_list"> = {
  async changes_list({ before, most }, { viewer, tools }) {
    const { page, problems } = await readChangeLog(
      { before, most },
      {
        store: tools.store,
        viewer,
        now: tools.now(),
        caller: "agent",
        openDb: tools.openDb,
      }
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
