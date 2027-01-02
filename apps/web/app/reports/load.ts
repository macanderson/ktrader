/**
 * The statement of a tenant's account for a choice: real money from Kalshi's records
 * (`ledger.ts`, with what earlier readings kept), or bots on paper from ktrader's (`paper.ts`).
 * `statementOf` of the core counts both the same way.
 *
 * A ledger is the same for every choice, so a change of the days or of an option asks
 * Kalshi nothing while a minute lasts. It is kept in this process alone, for each tenant.
 */
import { newYorkDay, newYorkDayStart } from "@ktrader/core"
import {
  type BotList,
  countsForSide,
  MAIN_PAPER_BOT,
  OLD_BOTS,
} from "@ktrader/core/bots/list"
import { botOfRun } from "@ktrader/core/bots/run-id"
import { orderStats } from "@ktrader/core/records/bot-trades"
import { endOfDay, statementOf } from "@ktrader/core/records/statement"
import type { AccountLedger } from "@ktrader/core/records/statement-cash"
import { curveOf } from "@ktrader/core/strategy/track"
import {
  type Db,
  type DocumentStore,
  isSuperUser,
  ownerOfBot,
  readBotList,
  tenantOf,
  type Viewer,
} from "@ktrader/db"
import { readKeptHistory } from "@ktrader/db/statement-kept"
import { listBookedFills, listSentOrders } from "@ktrader/db/statement-rows"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { openAccount } from "@ktrader/live/jobs/books-account"
import { quickRest } from "@ktrader/live/jobs/kalshi"
import type { Caller } from "@ktrader/live/jobs/seal"
import type { ReadKey } from "@ktrader/live/open-hub"

import { logError } from "@/server/log"

import { readTracks } from "../strategies/tracks"
import type {
  AgainstTests,
  ReadyStatement,
  StatementAnswer,
  StatementAsk,
  StatementBot,
  StatementMoney,
} from "./api"
import { ledgerOf, NOTHING_KEPT, readHistory } from "./ledger"
import { keptMarks } from "./marks"
import { botNamer, placedOrders, runInOrder, strategyNames } from "./names"
import { paperLedger, readPaperAccounts, readPaperFills } from "./paper"

/** How long a ledger is kept. A fill shows on the page a minute late at most. */
const KEPT_MS = 60_000

/** For the results. It holds no key, and one is enough for the process. */
const publicRest = quickRest()

export interface StatementTools {
  viewer: Viewer
  /** The documents of the tenant. */
  store: DocumentStore
  /** The database, or null when none is connected. */
  openDb: () => Promise<Db | null>
  now: () => number
  /** The read key of `viewer`'s tenant: `readKeyOf` of `server/read-key.ts`. */
  key: () => Promise<ReadKey>
  /** An agent gets no price of a market that is kept for a test. */
  caller: Caller
  /** Ledgers to show in place of the tenant's, for a browser test. */
  sample?: Record<StatementMoney, AccountLedger>
}

type Read =
  | { ledger: AccountLedger; problems: string[]; readTs: number }
  | { state: "no_key" | "no_records"; problem: string }

/** By tenant and kind of money: a ledger is never shown to another. */
const kept = new Map<string, { ts: number; read: Promise<Read> }>()

/** For tests: the next reading asks Kalshi again. */
export const forgetLedger = (): void => kept.clear()

/** The prices of open contracts are beside the point of a statement, so it does not wait long for them. */
const MARKS_MS = 3_000

const NOT_CONNECTED =
  "Your account at Kalshi is not connected to ktrader, so there is no statement of it."
const NO_RECORDS =
  "No database is connected, so nothing of the bots on paper is on record."
const NOTHING_SAVED =
  "The saved history of the account could not be read, so the statement holds only what Kalshi still lists."
const NO_BOTS =
  "ktrader's own record could not be read, so the trades do not say which bot and which strategy made them."

/** The account at Kalshi, with the bot and the strategy of every fill that ktrader knows. */
async function readReal(tools: StatementTools): Promise<Read> {
  const { viewer, store, openDb, now, key } = tools
  const found = await key()
  // What `openAccount` says then is for whoever sets the keys of this deployment.
  if (!found.credentials && !isSuperUser(viewer))
    return { state: "no_key", problem: NOT_CONNECTED }
  const account = openAccount(found, process.env)
  if ("problem" in account) return { state: "no_key", problem: account.problem }

  const problems: string[] = []
  const orElse = async <T>(
    read: Promise<T>,
    instead: T,
    problem: string
  ): Promise<T> =>
    read.catch((error: unknown) => {
      logError(problem, error)
      problems.push(problem)
      return instead
    })
  const db = await openDb().catch(() => null)
  const [saved, booked, nameOf] = await Promise.all([
    orElse(readKeptHistory(store, viewer), NOTHING_KEPT, NOTHING_SAVED),
    db && orElse(listBookedFills(db, viewer, "live"), null, NO_BOTS),
    db && strategyNames(db, viewer).catch(() => null),
  ])
  const orders = new Map(booked?.fills.map((fill) => [fill.orderId, fill]))
  const { history, cash, unread } = await readHistory({
    account: account.rest,
    rest: publicRest,
    bookedOrders: () => Promise.resolve(booked && new Set(orders.keys())),
    kept: saved,
    now: now(),
  })
  const whoPlaced = placedOrders(
    booked?.runs ?? [],
    nameOf ?? (() => "Not known")
  )
  const clientIds = new Map(
    history.fills.map(({ id, clientId }) => [id, clientId])
  )
  const ledger = ledgerOf(history, cash, unread)
  return {
    problems,
    readTs: now(),
    ledger: {
      ...ledger,
      fills: ledger.fills.map((fill) => {
        const own = orders.get(fill.orderId)
        const clientId = own?.clientId ?? clientIds.get(fill.id) ?? null
        const runId = own?.runId ?? (clientId && runInOrder(clientId))
        return runId && clientId
          ? {
              ...fill,
              ...whoPlaced({ runId, clientId, ticker: fill.ticker }),
            }
          : { ...fill, bot: null, strategy: null }
      }),
    },
  }
}

async function readPaper(
  { viewer, store, openDb, now }: StatementTools,
  bots: readonly string[]
): Promise<Read> {
  const db = await openDb()
  if (!db) return { state: "no_records", problem: NO_RECORDS }
  const [fills, accounts, nameOf] = await Promise.all([
    readPaperFills(db, store, viewer),
    readPaperAccounts(store, viewer, bots),
    strategyNames(db, viewer),
  ])
  return {
    ledger: paperLedger(fills, accounts, placedOrders(fills.runs, nameOf)),
    problems: [],
    readTs: now(),
  }
}

function readLedgerOf(
  tools: StatementTools,
  money: StatementMoney,
  bots: readonly string[]
): Promise<Read> {
  const { viewer, now, sample } = tools
  if (sample)
    return Promise.resolve({
      ...{ ledger: sample[money], problems: [], readTs: now() },
    })
  const isPaper = money === "paper"
  const name = `${tenantOf(viewer)} ${money} ${isPaper ? bots.join(" ") : ""}`
  for (const [whose, { ts }] of kept)
    if (now() - ts >= KEPT_MS) kept.delete(whose)
  const last = kept.get(name)
  if (last) return last.read
  const read = isPaper ? readPaper(tools, bots) : readReal(tools)
  kept.set(name, { ts: now(), read })
  // A reading that failed or found no key is not kept: the next one tries again.
  const forget = (): void => {
    if (kept.get(name)?.read === read) kept.delete(name)
  }
  read.then((found) => "state" in found && forget(), forget)
  return read
}

const UNREACHABLE: Record<StatementMoney, string> = {
  real: "Kalshi did not answer, so there is no statement right now. Try again in a minute.",
  paper:
    "The record of the bots on paper could not be read. Try again in a minute.",
}

/** What the trades of a period made beside what their tests had promised. `bots` as in `readBeside`. */
async function readTests(
  { viewer, store, openDb, caller }: StatementTools,
  money: StatementMoney,
  bots: readonly string[] | null,
  { from, to }: { from: string; to: string }
): Promise<AgainstTests | null> {
  const owner = ownerOfBot(viewer, { id: money, side: money })
  const { tracks } = await readTracks(
    { viewer: owner, store, openDb, caller },
    bots
  )
  const curve = curveOf(
    (tracks ?? []).filter(
      ({ bot: id, side }) =>
        side === money && (bots !== null || countsForSide({ id, side }))
    )
  )
  const before = curve.findLast(({ day }) => day < from)
  const days = curve
    .filter(({ day }) => day >= from && day <= to)
    .map(({ day, made, promised }) => ({
      day,
      made: made - (before?.made ?? 0),
      promised: promised - (before?.promised ?? 0),
    }))
  return days.length === 0
    ? null
    : { bot: bots?.length === 1 ? (bots[0] ?? money) : money, days }
}

/** What stands beside the trades and comes from ktrader's own record. It is left out when it cannot be read. `bots` are those that were asked for, null for all with real money. */
async function readBeside(
  tools: StatementTools,
  money: StatementMoney,
  bots: readonly string[] | null,
  period: { from: string; to: string }
): Promise<Pick<ReadyStatement, "orders" | "tests">> {
  if (tools.sample) return { orders: null, tests: null }
  const noon = (day: string): number => Date.parse(`${day}T17:00:00Z`)
  const mode = money === "real" ? "live" : "paper"
  const [orders, tests] = await Promise.all([
    (async () => {
      const db = await tools.openDb()
      if (!db) return null
      const sent = await listSentOrders(db, tools.viewer, mode, {
        fromTs: newYorkDayStart(noon(period.from)),
        toTs: endOfDay(period.to) + 1,
      })
      return orderStats(
        sent.filter(
          ({ runId }) =>
            bots === null || bots.includes(botOfRun({ id: runId, mode }))
        )
      )
    })().catch((error: unknown) => {
      logError("reading the orders of a statement", error)
      return null
    }),
    readTests(tools, money, bots, period).catch((error: unknown) => {
      logError("reading the tests beside a statement", error)
      return null
    }),
  ])
  return { orders, tests }
}

const facts = (ticker: string) => {
  const { asset, kind } = factsOf(ticker)
  return { asset: asset.name, kind: kind.name }
}

const listedBots = async ({
  store,
  viewer,
  sample,
}: StatementTools): Promise<BotList> =>
  sample ? OLD_BOTS : ((await readBotList(store, viewer))?.bots ?? OLD_BOTS)

export async function readStatement(
  tools: StatementTools,
  { money, bots, from, to, manual, balances }: StatementAsk
): Promise<StatementAnswer> {
  const now = tools.now()
  const today = newYorkDay(now)
  // On paper nothing is added up that nobody asked for: many bots make the same trade.
  const asked = bots ?? (money === "paper" ? [MAIN_PAPER_BOT] : null)
  const list = await listedBots(tools).catch(() => OLD_BOTS)
  const strange = list.filter(
    ({ id, side }) => side !== money && asked?.includes(id)
  )
  if (strange.length > 0)
    return {
      state: "wrong_bots",
      problem: `${strange.map(({ name }) => name).join(", ")} trades with ${money === "paper" ? "real money" : "play money"}. Real money and paper are never in one statement.`,
    }
  let read: Read
  try {
    read = await readLedgerOf(tools, money, asked ?? [])
  } catch (error) {
    logError(`reading the ledger of ${money} money`, error)
    return { state: "unreachable", problem: UNREACHABLE[money] }
  }
  if ("state" in read) return read
  const last = to === null || to > today ? today : to
  const options = {
    ...{ from: from !== null && from > last ? last : from, to: last },
    ...{ manual, balances, now, factsOf: facts },
    // A ledger of paper holds the chosen bots alone.
    bots: money === "paper" ? null : asked,
  }
  const { ledger, problems } = read
  const nameOf = botNamer(list)
  let statement = statementOf(ledger, options)
  let unpriced: string[] = []
  if (statement.open.length > 0 && !tools.sample) {
    const marks = await keptMarks(
      publicRest,
      statement.open.map(({ ticker }) => ticker),
      {
        ...{ now, caller: tools.caller },
        atTs: Math.min(endOfDay(statement.period.to), now),
        signal: AbortSignal.timeout(MARKS_MS),
      }
    ).catch((error: unknown) => {
      logError("reading what open contracts are worth", error)
      unpriced = ["What open contracts were worth could not be read."]
      return {}
    })
    statement = statementOf(ledger, { ...options, marks })
  }
  const { groups } = statement.performance
  return {
    state: "ready",
    money,
    statement: {
      ...statement,
      performance: {
        ...statement.performance,
        groups: {
          ...groups,
          bot: groups.bot.map((one) => ({
            ...one,
            name: /^(real|paper|b[0-9a-z]{5})$/.test(one.name)
              ? nameOf(one.name)
              : one.name,
          })),
        },
      },
    },
    bots: list
      .filter(({ side }) => side === money)
      .map(({ id, name }): StatementBot => ({ id, name })),
    chosen: (asked ?? []).map((id) => ({ id, name: nameOf(id) })),
    ...(await readBeside(tools, money, asked, statement.period)),
    problems: [
      ...problems,
      ...statement.unread.map(
        ({ list: missing, problem }) =>
          `${missing} could not be read: ${problem}.`
      ),
      ...unpriced,
    ],
    today,
    readTs: read.readTs,
  }
}
