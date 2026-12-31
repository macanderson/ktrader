/**
 * The stored record (`strategies_record`) against what the pages work out anew
 * (`trading_overview`): the same made-up trades, read both ways, have to give the same
 * strategies, contracts, trades and profit.
 */
import { DEFAULT_LIMITS, planFor, type Rule } from "@ktrader/core"
import { newRunId } from "@ktrader/core/bots/run-id"
import { orderPrefix } from "@ktrader/core/plan-legs"
import { newClientId } from "@ktrader/core/risk/order-machine"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { type BotRun, deleteWholeRun, saveBotHistory } from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { botRuns, outcomes } from "@ktrader/db/schema"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { fill, outcome } from "@ktrader/db/testing/samples"
import { systemClock } from "@ktrader/live/clock"
import { runTrack } from "@ktrader/live/jobs/track"
import { afterAll, beforeAll, expect, it } from "vitest"

import { invoke } from "../../server/capabilities/invoke"
import { NOW, OWNER, testTools } from "../../server/testing/tools"
import { MODES_OF } from "../bot/side"

const HOUR = 3_600_000
const DAY = 24 * HOUR
const [FIRST, SECOND] = ["learned-odds@12", "learned-odds@13"].map((id) => {
  const found = findVersion(id)
  if (!found) throw new Error(`The test needs ${id}.`)
  return found.rule
}) as [Rule, Rule]

let test: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())

const runOf = (
  id: string,
  mode: BotRun["mode"],
  startedTs: number
): BotRun => ({
  ...{ id, mode, plan: planFor(FIRST), limits: DEFAULT_LIMITS },
  ...{ limitChanges: [], startedTs, updatedTs: NOW, endedTs: null },
  ...{ stopReason: null, pnl: 0, fees: 0 },
})

let next = 0
/** Three contracts of YES at 56 cents. `leg` is the strategy of a set that sent the order. */
const bought = (run: string, ticker: string, ts: number, leg?: string) => {
  next += 1
  const by = leg === undefined ? run : orderPrefix(run, leg)
  return fill({
    ...{ id: `agree-${next}`, ticker, ts },
    clientId: newClientId(by, ticker, next),
  })
}

const save = (run: BotRun, fills: ReturnType<typeof bought>[]) =>
  saveBotHistory(test.db, OWNER, { run, orders: [], fills, equity: [] })

interface Line {
  bot: string
  strategy: string
  series: string
  trades: number
  days: number
  cents: number
  dollars: number
}
const inOrder = (lines: Line[]): Line[] => {
  const key = ({ bot, strategy, series }: Line) =>
    `${bot} ${series} ${strategy}`
  return lines.sort((a, b) => (key(a) < key(b) ? -1 : 1))
}

interface Live {
  trades: number
  days: number
  centsAContractAfterFees: number
  madeDollars: number
}
interface Overview {
  bots: Record<string, { made: { allTime: { madeDollars: number } } }>
  contracts: {
    series: string
    bots: Record<string, { strategies: { title: string; live: Live | null }[] }>
  }[]
}
interface Recorded {
  strategies: (Omit<Live, "madeDollars"> & {
    bot: string
    strategy: string
    series: string
    profitDollars: number
  })[]
}

it("says the same as the trading overview about the same trades", async () => {
  const { db } = test
  const tools = testTools(OWNER, () => Promise.resolve(db))
  const [old, set, gone] = [6, 3, 5].map((days) =>
    newRunId(false, NOW - days * DAY)
  ) as [string, string, string]
  const other = newRunId(false, NOW - 2 * DAY, "b00001")
  const money = newRunId(true, NOW - 4 * DAY)
  const results: Record<string, "yes" | "no"> = {}
  const market = (series: string, n: number, result?: "yes" | "no") => {
    const ticker = `${series}-AGREE-${n}`
    if (result) results[ticker] = result
    return ticker
  }
  const both = market("KXBTC15M", 1, "yes")

  // The bot on paper: a run of one strategy, and then two of them that buy the same market.
  await save(runOf(old, "paper", NOW - 6 * DAY), [
    bought(old, market("KXBTC15M", 2, "no"), NOW - 5 * DAY),
    bought(old, market("KXETH15M", 3, "yes"), NOW - 5 * DAY),
  ])
  await save(
    {
      ...runOf(set, "paper", NOW - 3 * DAY),
      plan: {
        kind: "set",
        legs: [["one", FIRST] as const, ["two", SECOND] as const].map(
          ([id, rule]) => ({
            ...{ id, rule, markets: [{ series: "KXBTC15M", share: 1 }] },
          })
        ),
      },
    },
    [
      bought(set, both, NOW - DAY, "one"),
      bought(set, both, NOW - DAY, "two"),
      bought(set, market("KXBTC15M", 4, "no"), NOW - HOUR, "two"),
      // Nobody knows its result yet.
      bought(set, market("KXBTC15M", 5), NOW - HOUR, "one"),
    ]
  )
  // Another bot on paper has the same strategy, on the same market and on others.
  await save(runOf(other, "paper", NOW - 2 * DAY), [
    bought(other, both, NOW - DAY),
    bought(other, market("KXBTC15M", 6, "yes"), NOW - 2 * HOUR),
    bought(other, market("KXSOL15M", 7, "yes"), NOW - 2 * HOUR),
  ])
  // A run that is deleted counts nowhere.
  await save(runOf(gone, "paper", NOW - 5 * DAY), [
    bought(gone, market("KXBTC15M", 8, "yes"), NOW - 4 * DAY),
  ])
  await save(runOf(money, "live", NOW - 4 * DAY), [
    bought(money, both, NOW - DAY),
    bought(money, market("KXETH15M", 9, "no"), NOW - 3 * DAY),
  ])
  await db.insert(outcomes).values(
    Object.entries(results).map(([ticker, result]) => ({
      ...outcome({ ticker, result }),
      recordedTs: NOW,
    }))
  )
  const write = async () => {
    const { did } = await runTrack({
      ...{ store: tools.store, viewer: OWNER, modes: MODES_OF },
      ...{ openDb: tools.openDb, deadline: NOW + 60_000 },
      clock: { ...systemClock, now: tools.now },
    })
    expect(did.problem).toBeNull()
  }
  const read = async <T>(
    id: "strategies_record" | "trading_overview"
  ): Promise<T> => {
    const answer = await invoke(
      id,
      {},
      { viewer: OWNER, tools, via: "mcp", conversation: null }
    )
    if (!answer.ok || answer.value.kind !== "done")
      throw new Error("No answer.")
    return answer.value.value as T
  }
  const readBoth = async () => {
    const { strategies } = await read<Recorded>("strategies_record")
    const overview = await read<Overview>("trading_overview")
    const recorded = strategies.map(
      ({ bot, strategy, series, trades, days, ...line }): Line => ({
        ...{ bot, strategy, series, trades, days },
        cents: line.centsAContractAfterFees,
        dollars: line.profitDollars,
      })
    )
    const shown = overview.contracts.flatMap(({ series, bots }) =>
      Object.entries(bots).flatMap(([bot, own]) =>
        own.strategies.flatMap(({ title, live }): Line[] =>
          // The record has no line before the first result.
          live === null || live.trades === 0
            ? []
            : [
                {
                  ...{ bot, strategy: title, series },
                  ...{ trades: live.trades, days: live.days },
                  cents: live.centsAContractAfterFees,
                  dollars: live.madeDollars,
                },
              ]
        )
      )
    )
    return { recorded: inOrder(recorded), shown: inOrder(shown), overview }
  }

  await write()
  expect(await deleteWholeRun(db, OWNER, gone)).toBe(true)
  // The line of that day goes at once, and the job has it right an hour later.
  await write()
  const { recorded, shown, overview } = await readBoth()
  expect(shown).toEqual(recorded)
  // Both could be wrong the same way, so here is what was traded.
  expect(
    recorded.map(({ bot, strategy, series, trades, days }) => [
      ...[bot, series, strategy.slice(0, "Learned odds 12".length)],
      ...[trades, days],
    ])
  ).toEqual([
    ["paper", "KXBTC15M", "Learned odds 12", 2, 2],
    ["paper", "KXBTC15M", "Learned odds 13", 2, 2],
    ["paper", "KXETH15M", "Learned odds 12", 1, 1],
    ["real", "KXBTC15M", "Learned odds 12", 1, 1],
    ["real", "KXETH15M", "Learned odds 12", 1, 1],
  ])
  // The strategies of a bot make what the bot made.
  for (const bot of ["paper", "real"])
    expect(
      recorded
        .filter((line) => line.bot === bot)
        .reduce((sum, { dollars }) => sum + dollars, 0)
    ).toBeCloseTo(overview.bots[bot]?.made.allTime.madeDollars ?? NaN, 6)

  // More runs since than one page of `listRuns` holds.
  await db.insert(botRuns).values(
    Array.from({ length: 501 }, (_, n) => ({
      ...runOf(newRunId(false, NOW - HOUR + n), "paper", NOW - HOUR + n),
      ...{ userId: OWNER.userId },
    }))
  )
  await write()
  const later = await readBoth()
  expect(later.recorded).toEqual(recorded)
  expect(later.shown).toEqual(recorded)
})
