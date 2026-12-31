/**
 * Everything that a page reads on the server, by name. A page never calls these:
 * it asks `pageReading` in `ask.ts`, which reads here or, on a frontend
 * (`BACKEND_URL`), at `/api/pages/<name>` of the backend.
 *
 * Every reading asks for the person itself. One that needs a feature is null for an
 * account without it. What it answers has to be plain data: see `plain.ts`.
 */
import { can, getDocuments, getProfile, getViewer } from "@ktrader/db"
import {
  type Check,
  exactly,
  isId,
  listOf,
  oneOf,
  orNull,
} from "@ktrader/db/check"

import { readBot } from "@/app/api/bot/service"
import { botTools } from "@/app/api/bot/tools"
import { backtestTools } from "@/app/api/backtest/tools"
import type { BotSide } from "@/app/bot/side"
import { currentFlowHistory } from "@/app/flow/kept"
import type { JournalRequest } from "@/app/journal/address"
import { cachedJournal, cachedScores } from "@/app/journal/cached"
import { readJournal } from "@/app/journal/load"
import { requestSources } from "@/app/journal/sources"
import { readLab } from "@/app/lab/load"
import { readNews } from "@/app/news/load"
import { requireOwnerPage, requireViewerPage } from "@/app/owner"
import { readStrategiesPage } from "@/app/strategies/load"
import { contractWith } from "@/app/trading/contracts"
import { readContract, readTrading } from "@/app/trading/load"
import { readSetup } from "@/lib/backtest/server/service"
import { lockedFields } from "@/lib/settings/access"
import { fieldsOf, findPage } from "@/lib/settings/registry"
import { missingSettings, type SettingId } from "@/lib/setup"

import type { MissingSetting } from "@ktrader/ui/kit/setup-notice"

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
const isSide = oneOf<BotSide>({ real: true, paper: true })
const isShow = oneOf<JournalRequest["show"]>({
  scored: true,
  calls: true,
  all: true,
})
const isSetting = oneOf<SettingId>({
  prices: true,
  journal: true,
  storage: true,
  jobs: true,
})

/** The two bots from before the list, or null when bots are not part of the account. */
async function bothBots() {
  const [paper, real] = [await botTools("paper"), await botTools("real")]
  return can(paper.viewer, "practice_bot") ? { paper, real } : null
}

export const READINGS = {
  /** What the menu calls whoever is using the app. */
  account: reading(isNothing, async () => {
    await requireOwnerPage()
    return getProfile(await getViewer())
  }),

  /** What the instance that holds the data is missing. */
  missing: reading<readonly SettingId[], MissingSetting[]>(
    listOf(isSetting),
    async (only) => {
      await requireOwnerPage()
      return missingSettings(process.env, only)
    }
  ),

  /** Null for a page of settings that does not exist. */
  settings: reading(isId, async (slug) => {
    await requireOwnerPage()
    const page = findPage(slug)
    if (!page) return null
    const viewer = await getViewer()
    return {
      locked: lockedFields(viewer, fieldsOf(page)),
      profile: await getProfile(viewer),
    }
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

  strategies: reading(isNothing, async () => {
    const bots = await bothBots()
    return (
      bots && {
        sample: bots.paper.sample,
        page: await readStrategiesPage(bots),
      }
    )
  }),

  bot: reading(isSide, async (side) => {
    const read = await readBot(await botTools(side))
    return read.ok ? read.value : null
  }),

  backtest: reading(isNothing, async () => {
    const tools = await backtestTools()
    return can(tools.viewer, "backtest") ? readSetup(tools) : null
  }),

  journal: reading(
    exactly<JournalRequest>({ show: isShow, before: orNull(isId) }),
    async (request) => {
      const sources = await requestSources()
      if (!can(sources.viewer, "journal")) return null
      const { sample } = sources
      const read = await readJournal(sources, request, (quarter, asked) =>
        cachedJournal(sample, quarter, asked.show, asked.before)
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

  news: reading(isNothing, async () => {
    const viewer = await requireViewerPage("live")
    return viewer && readNews(getDocuments())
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
