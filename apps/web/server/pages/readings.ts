/**
 * Everything that a page reads on the server, by name. A page never calls these:
 * it asks `pageReading` in `ask.ts`, which reads here or, on a frontend
 * (`BACKEND_URL`), at `/api/pages/<name>` of the backend.
 *
 * Every reading asks for the person itself and reads in their tenant. One that needs a feature
 * is null for an account without it, and `system` is the super user alone. What it answers has to be plain data: see `plain.ts`.
 */
import { inUse, type ListedBot, OLD_BOTS } from "@ktrader/core/bots/list"
import { can, isSuperUser, readBotList } from "@ktrader/db"
import {
  type Check,
  exactly,
  isBoolean,
  isCount,
  isId,
  isText,
  listOf,
  oneOf,
  orNull,
} from "@ktrader/db/check"

import { type ContractChoice, choiceOf } from "@ktrader/kalshi/contract-choice"

import { type BotTools, readBot } from "@/app/api/bot/service"
import { botTools, onList } from "@/app/api/bot/tools"
import { readBots } from "@/app/api/bots/list"
import { readRunLedger, readVersionRuns } from "@/app/api/bots/runs"
import { backtestTools } from "@/app/api/backtest/tools"
import { currentFlowHistory } from "@/app/flow/kept"
import type { JournalRequest } from "@/app/journal/address"
import { cachedJournal, cachedScores } from "@/app/journal/cached"
import { readJournal } from "@/app/journal/load"
import { requestSources } from "@/app/journal/sources"
import { readLab } from "@/app/lab/load"
import { readNews } from "@/app/news/load"
import { requireUserPage, requireViewerPage } from "@/app/owner"
import { readLabBench } from "@/lib/lab/bench/load"
import { readLabGaps } from "@/lib/lab/gaps/load"
import {
  type ChangesAsked,
  readLabChanges,
  readLabExperiment,
  readLabExperiments,
  readLabResults,
  requestLab,
  type ResultsAsked,
} from "@/lib/lab/experiments/load"
import type {
  AskedStatus,
  ExperimentsAsked,
} from "@/lib/lab/experiments/address"
import { readCandidates, requestCandidates } from "@/app/shepherd/candidates"
import { beforeOf, readShepherdPage, requestWakes } from "@/app/shepherd/load"
import { readDeletedStrategies } from "@/app/strategies/deleted"
import { hashOf } from "@/app/strategies/hash"
import { readStrategiesPage, readStrategyResults } from "@/app/strategies/load"
import { isStrategyRef, ruleOf } from "@/app/strategies/names"
import { contractWith } from "@/app/trading/contracts"
import { readContract, readTrading } from "@/app/trading/load"
import { readSetup } from "@/lib/backtest/server/service"
import { lockedFields } from "@/lib/settings/access"
import { fieldsOf, findPage } from "@/lib/settings/registry"
import { readLabSearch } from "@/lib/lab/search/load"
import { readLabStrategies, readLabStrategy } from "@/lib/lab/strategies/load"
import { missingSettings, type SettingId } from "@/lib/setup"

import type { MissingSetting } from "@ktrader/ui/kit/setup-notice"

import { logError } from "../log"
import { profileOf } from "../profile"
import { readShared } from "../sharing/member"
import { storageOf } from "../storage"

import type { Plain } from "./plain"

interface Reading<Asked, Told> {
  /** The shape of what is asked. The backend refuses anything else. */
  isAsked: Check<Asked>
  read(asked: Asked): Promise<Told>
}

const reading = <Asked, Told>(
  isAsked: Check<Asked>,
  read: (asked: Asked) => Promise<Told>
): Reading<Asked, Told> => ({ isAsked, read })

const isNothing: Check<null> = (value) => value === null
const isShow = oneOf<JournalRequest["show"]>({
  scored: true,
  calls: true,
  all: true,
})
const isStatus = oneOf<AskedStatus>({
  planned: true,
  running: true,
  done: true,
  abandoned: true,
  passes: true,
  fails: true,
  unclear: true,
  repeated: true,
})
const isSetting = oneOf<SettingId>({
  prices: true,
  journal: true,
  storage: true,
  jobs: true,
})

/** What the address of the Journal page can ask for. How many rows there are is the page's own number. */
type JournalAsked = Omit<JournalRequest, "most">
const isIds = listOf(isId)
const isChoice = exactly<ContractChoice>({
  class: isIds,
  asset: isIds,
  kind: isIds,
})

/** `null` in place of what could not be read. The log says why, and the page that it is missing. */
const orLog = (doing: string) => (error: unknown) => {
  logError(doing, error)
  return null
}

/** The strategies that the owner deleted. None when that cannot be read: the bots are shown all the same. */
async function goneFrom({ store, viewer }: BotTools): Promise<string[]> {
  const deleted = await readDeletedStrategies(store, viewer).catch(
    orLog("reading which strategies were deleted")
  )
  return (deleted ?? []).map(({ hash }) => hash)
}

/** The two bots from before the list, or null when bots are not part of the account. */
async function bothBots() {
  const [paper, real] = [await botTools("paper"), await botTools("real")]
  return can(paper.viewer, "practice_bot") ? { paper, real } : null
}

export const READINGS = {
  /** What the menu calls whoever is using the app. */
  account: reading(isNothing, async () => {
    const viewer = await requireUserPage()
    return { ...(await profileOf(viewer)), isSuperUser: isSuperUser(viewer) }
  }),

  /** What the instance that holds the data is missing. Only the super user can add it, so nobody else is told. */
  missing: reading<readonly SettingId[], MissingSetting[]>(
    listOf(isSetting),
    async (only) => {
      const viewer = await requireViewerPage("system")
      return viewer ? missingSettings(process.env, only) : []
    }
  ),

  /** Null for a page of settings that does not exist. */
  settings: reading(isId, async (slug) => {
    const viewer = await requireUserPage()
    const page = findPage(slug)
    // For somebody who may not have it, a page does not exist.
    if (!page || (page.needs && !can(viewer, page.needs))) return null
    return {
      locked: lockedFields(viewer, fieldsOf(page)),
      profile: await profileOf(viewer),
    }
  }),

  /** What is shared with a user, and how their bot does. Null for the super user, who has bots of their own. */
  shared: reading(isNothing, async () => {
    const viewer = await requireViewerPage("shared_strategies")
    if (!viewer) return null
    const shown = await readShared({
      ...{ viewer, store: storageOf(viewer).store, now: () => Date.now() },
    })
    return shown.ok ? shown.value : null
  }),

  /** What both bots trade, for the dashboard, the markets and the Bot page. */
  trading: reading(isNothing, async () => {
    const bots = await bothBots()
    return (
      bots && { sample: bots.paper.sample, trading: await readTrading(bots) }
    )
  }),

  /** One contract type by the id in its address. `found` is null when nobody has it. */
  contract: reading(isId, async (id) => {
    const bots = await bothBots()
    if (!bots) return null
    const facts = contractWith(id)
    return {
      sample: bots.paper.sample,
      found: facts && (await readContract(bots, facts)),
    }
  }),

  /** Every strategy there is, so it is for the super user: what they share with somebody is in `strategy-shares.ts` of `@ktrader/db`. */
  strategies: reading(isNothing, async () => {
    const viewer = await requireViewerPage("system")
    const bots = viewer && (await bothBots())
    return (
      bots && {
        sample: bots.paper.sample,
        page: await readStrategiesPage(bots),
      }
    )
  }),

  /** One strategy by its name of `app/strategies/names.ts`. `result` is null when there is none. */
  strategy: reading(isText, async (ref) => {
    const viewer = await requireViewerPage("system")
    const bots = viewer && (await bothBots())
    if (!bots) return null
    const { sample } = bots.paper
    const rule = isStrategyRef(ref) ? await ruleOf(ref, bots.paper) : null
    const hash = rule && hashOf(rule)
    if (hash === null) return { sample, result: null }
    const [result = null] = await readStrategyResults(bots, { hash })
    return { sample, result }
  }),

  /** Every run that a strategy took part in. Apart, because it counts every trade of them. */
  strategyRuns: reading(isText, async (ref) => {
    const tools = await botTools("paper")
    return readVersionRuns(tools, ref)
  }),

  /** One bot by its id on the list. The page of a bot that is not there does not exist. */
  bot: reading(isText, async (id) => {
    const found = await onList(id, botTools)
    if (!found.ok) return "not_on_list" as const
    const read = await readBot(found.value)
    return read.ok ? read.value : null
  }),

  /** The newest run of that bot. Apart, because it reads every trade and the tests. */
  newestRun: reading(isText, async (id) => {
    const found = await onList(id, botTools)
    return found.ok ? readRunLedger(found.value, null) : found
  }),

  /** The bots to change between on the page of this one, and its name: null when it is not on the list. */
  botSwitch: reading(isText, async (id) => {
    const tools = await botTools("paper")
    if (!can(tools.viewer, "practice_bot")) return null
    const list = await readBotList(tools.store, tools.viewer).catch(
      orLog("reading the list of bots")
    )
    const all: readonly ListedBot[] = list?.bots ?? OLD_BOTS
    // One that was put away is on nobody's switch, except while its own page is open.
    const bots = all.filter((bot) => inUse([bot]).length > 0 || bot.id === id)
    return {
      name: bots.find((bot) => bot.id === id)?.name ?? null,
      bots: bots.map(({ id, name, side }) => ({ id, name, side })),
    }
  }),

  bots: reading(isNothing, async () => {
    const tools = await botTools("paper")
    const [read, gone] = await Promise.all([readBots(tools), goneFrom(tools)])
    return read.ok ? { sample: tools.sample, first: read.value, gone } : null
  }),

  /** The shepherd's reports, from the one before this wake on. `reading` is null when they cannot be read. */
  wakes: reading(orNull(isId), async (before) => {
    const context = await requestWakes()
    if (!context) return null
    const reading = await readShepherdPage(
      beforeOf(before ?? undefined),
      context
    ).catch(orLog("reading the shepherd's reports"))
    return { reading }
  }),

  /** The rules on trial, apart from the reports, so that neither waits for the other or fails with it. */
  candidates: reading(orNull(isCount), async (before) => {
    const context = await requestCandidates()
    if (!context) return null
    const page = await readCandidates(before, context).catch(
      orLog("reading the rules on trial")
    )
    return { page }
  }),

  /** What the research has found so far. Null for an account without it. */
  labResults: reading(
    exactly<ResultsAsked>({ isUnusedWhole: isBoolean }),
    async (asked) => {
      const context = await requestLab()
      return context && readLabResults(asked, context)
    }
  ),

  /** How the search for strategies stands. Null for an account without the research. */
  labSearch: reading(isNothing, async () => {
    const context = await requestLab()
    return context && readLabSearch(context)
  }),

  /** Every strategy with its state, its evidence and what it needs. Null for an account without the research. */
  labBench: reading(isNothing, async () => {
    const viewer = await requireViewerPage("system")
    const bots = viewer && (await bothBots())
    return (
      bots && { sample: bots.paper.sample, bench: await readLabBench(bots) }
    )
  }),

  /** What the gap scanner found, on paper. Null for an account without the research. */
  labGaps: reading(isNothing, async () => {
    const context = await requestLab()
    return context && readLabGaps(context)
  }),

  /** The experiment registry. Null for an account without it. */
  experiments: reading(
    exactly<ExperimentsAsked>({
      text: orNull(isId),
      subject: orNull(isId),
      status: orNull(isStatus),
      partOf: orNull(isId),
      before: orNull(isId),
    }),
    async (asked) => {
      const context = await requestLab()
      return context && readLabExperiments(asked, context)
    }
  ),

  /** One experiment, whole. */
  experiment: reading(isId, async (id) => {
    const context = await requestLab()
    return context && readLabExperiment(id, context)
  }),

  /** What was changed about the trading, by anybody. */
  changes: reading(
    exactly<ChangesAsked>({ before: orNull(isId) }),
    async (asked) => {
      const context = await requestLab()
      return context && readLabChanges(asked, context)
    }
  ),

  backtest: reading(isNothing, async () => {
    const tools = await backtestTools()
    return can(tools.viewer, "backtest") ? readSetup(tools) : null
  }),

  journal: reading(
    exactly<JournalAsked>({
      show: isShow,
      before: orNull(isId),
      choice: isChoice,
    }),
    async ({ show, before, choice }) => {
      const sources = await requestSources()
      if (!can(sources.viewer, "journal")) return null
      const { sample } = sources
      // Read once more, so that it is a choice that an address can name.
      const request = { show, before, choice: choiceOf(choice) }
      const read = await readJournal(sources, request, (quarter, asked) =>
        cachedJournal(sample, quarter, asked.show, asked.before, asked.choice)
      )
      return { sample, read }
    }
  ),

  lab: reading(isNothing, async () => {
    const sources = await requestSources()
    if (!can(sources.viewer, "journal")) return null
    const { sample } = sources
    const read = await readLab(sources, (quarter) =>
      cachedScores(sample, quarter)
    )
    return { sample, read }
  }),

  /** The strategies for the Lab. Null for an account without bots. */
  labStrategies: reading(isNothing, async () => {
    const viewer = await requireViewerPage("system")
    if (!viewer) return null
    const tools = await botTools("paper", viewer)
    return { sample: tools.sample, ...(await readLabStrategies(tools)) }
  }),

  /** One of them. `found` is null when there is none with this id. */
  labStrategy: reading(isId, async (id) => {
    const viewer = await requireViewerPage("system")
    if (!viewer) return null
    const tools = await botTools("paper", viewer)
    return { sample: tools.sample, ...(await readLabStrategy(id, tools)) }
  }),

  news: reading(isNothing, async () => {
    const viewer = await requireViewerPage("live")
    return viewer && readNews(storageOf(viewer).store)
  }),

  /** These are the records that the Journal shows too, so it asks for the same feature. */
  flow: reading(isNothing, async () => {
    const viewer = await requireViewerPage("journal")
    return viewer && currentFlowHistory()
  }),
}

export type ReadingName = keyof typeof READINGS

/** What a page has to say to get this reading. */
export type Asked<N extends ReadingName> =
  (typeof READINGS)[N] extends Reading<infer A, unknown> ? A : never

/** What the reading answers. */
export type Told<N extends ReadingName> = Awaited<
  ReturnType<(typeof READINGS)[N]["read"]>
>

/** The readings that would arrive at the frontend as something else. */
type NotPlain = {
  [N in ReadingName]: [Told<N>] extends [Plain<Told<N>>] ? never : N
}[ReadingName]
/** Does not compile when a reading holds a date, a map, a set or a bigint. The error names it. */
true satisfies [NotPlain] extends [never] ? true : NotPlain

export const isReadingName = (name: string): name is ReadingName =>
  Object.hasOwn(READINGS, name)

/** The address of a reading at the backend. */
export const PAGES_PATH = "/api/pages"
/** The parameter that holds what is asked, packed. */
export const ASKED = "asked"
