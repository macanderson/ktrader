/**
 * What the tests of the bench of strategies share: a database, documents, bots, a judge and
 * trades. Every bot, number and result is made up. A test that uses it lifts the seal with a
 * `vi.mock` of its own, because the made-up results lie in the sealed weeks: `bench.test.ts`.
 */
import { planFor } from "@ktrader/core"
import { newRunId } from "@ktrader/core/bots/run-id"
import {
  type CatalogVersion,
  findVersion,
} from "@ktrader/core/strategy/catalog"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import { candidateBar } from "@ktrader/core/watch/candidate"
import { startJudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import {
  botFolder,
  ownerOfBot,
  readBotList,
  saveBotHistory,
  writeBotStatus,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { outcomes } from "@ktrader/db/schema"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { fill, outcome, run } from "@ktrader/db/testing/samples"
import { readCandidateList } from "@ktrader/live/candidate-store"
import {
  CANDIDATES_ACCEPTED,
  candidateTestsDocument,
  startCandidateTests,
} from "@ktrader/live/candidate-tests"
import { systemClock } from "@ktrader/live/clock"
import type { JobReport } from "@ktrader/live/jobs/report"
import { saveFirstDays } from "@ktrader/live/testing/candidate-days"
import { afterAll, beforeAll, beforeEach } from "vitest"

import type { BotTools } from "../../app/api/bot/service"
import type { BotSide } from "../../app/bot/side"
import { readLabBench } from "../../lib/lab/bench/load"
import { type BenchMovesDid, runBenchMoves } from "../bench-moves-job"
import type { BenchLegTold, StrategyBench } from "../capabilities/bench"
import type { Asker } from "../capabilities/invoke"

import { invokeWithWhy } from "./invoke"
import { botStatus, NOW, OWNER, type TestTools, testTools } from "./tools"

const HOUR = 3_600_000
const DAY = 24 * HOUR

export const BITCOIN = "KXBTC15M"
export const ETHER = "KXETH15M"
export const SOLANA = "KXSOL15M"

export const catalogVersion = (id: string): CatalogVersion => {
  const found = findVersion(id)
  if (!found) throw new Error(`The catalog has no ${id}. Take another one.`)
  return found
}
export const ON_PAPER = catalogVersion("above-98@1")
export const WITH_MONEY = catalogVersion("learned-odds@4")
export const JUDGED = catalogVersion("learned-odds@2")
export const ON_NO_BOT = catalogVersion("learned-odds@1")

/** What the entry at this place needs while no idea before it was found. */
export const barAt = (place: number): number =>
  candidateBar(place, 0, CANDIDATES_ACCEPTED)

/** What the program on the server says of a bot. */
type Said = Parameters<typeof writeBotStatus>[2]

/** A program that reads the list, so that bots can be made. */
export const statusOf = (
  mode: "live" | "paper",
  more: Partial<Said> = {}
): Said => ({
  ...botStatus(mode),
  ...{ engine: ENGINE_VERSION, grows: true, sets: true, shares: true },
  listed: true,
  ...more,
})

/** A run that trades one version on one series, whose stake its results moved from a whole one to `share`. */
export const runOf = (
  { hash }: CatalogVersion,
  series: string,
  share: number
): Partial<Said> => ({
  ...{ state: "running", runId: "r" },
  legs: [
    {
      ...{ id: "s1", strategy: hash, markets: [{ series, share: 1 }] },
      ...{ pnl: 0, fees: 0 },
      edge: {
        ...{ share, measured: share, orders: 9, contracts: 900 },
        ...{ expected: 10, made: 1, follows: true },
        sentence: "As the bot says.",
      },
    },
  ],
})

export const legOf = (
  { legs }: StrategyBench,
  { id }: CatalogVersion,
  on: string
): BenchLegTold => {
  const leg = legs.find((one) => one.version === id && one.series === on)
  if (!leg) throw new Error(`The bench has no leg of ${id} on ${on}.`)
  return leg
}

/** The two bots from before the list, as the owner's own job has them and not as an agent. */
export const botsOfOwner = async (
  tools: TestTools
): Promise<Record<BotSide, BotTools>> => ({
  paper: { ...(await tools.bot("paper")), caller: "person" },
  real: { ...(await tools.bot("real")), caller: "person" },
})

/** The job that writes the log of moves, for the owner and at the time of the test's clock. */
export const lookAtBench = (
  tools: TestTools
): Promise<JobReport<BenchMovesDid>> =>
  runBenchMoves({
    store: tools.store,
    clock: { ...systemClock, now: tools.now },
    deadline: Infinity,
    openDb: tools.openDb,
    bots: () => botsOfOwner(tools),
  })

interface BotId {
  id: string
  side: "paper" | "real"
}

/** Call it at the top of a test file. Everything is empty again before each test. */
export function benchWorld() {
  const world = {} as {
    test: TestDatabase
    tools: TestTools
    asker: Asker
    /** For a second world in one test: everything is empty again. */
    startAgain: () => Promise<void>
  }
  beforeAll(async () => {
    world.test = await openTestDatabase()
    await ensureSchema(world.test.db)
  })
  afterAll(() => world.test.close())
  world.startAgain = async () => {
    await startOver(world.test)
    world.tools = testTools(OWNER, () => Promise.resolve(world.test.db))
    world.asker = {
      ...{ viewer: OWNER, tools: world.tools },
      ...{ via: "cli", conversation: null },
    }
    await saveFirstDays(world.tools.store)
    await says({ id: "real", side: "real" }, {})
    await says({ id: "paper", side: "paper" }, {})
  }
  beforeEach(world.startAgain)

  const says = ({ id, side }: BotId, more: Partial<Said>): Promise<void> =>
    writeBotStatus(
      world.tools.store,
      ownerOfBot(OWNER, { id, side }),
      statusOf(side === "real" ? "live" : "paper", more)
    )

  const ask = async (name: string, input: object): Promise<unknown> => {
    const answer = await invokeWithWhy(name, input, world.asker)
    if (!answer.ok) throw new Error(answer.refusal.error)
    return answer.value.value
  }

  const makeBot = async (
    name: string,
    { id }: CatalogVersion,
    series: string,
    more: object
  ): Promise<string> => {
    await ask("bot_create", {
      ...{
        name,
        strategies: [{ strategy: `version:${id}`, markets: [{ series }] }],
      },
      ...more,
    })
    const list = await readBotList(world.tools.store, OWNER)
    return list?.bots.find((bot) => bot.name === name)?.id ?? ""
  }

  /** One bot on paper and one with real money, both started. */
  const makeBoth = async () => ({
    wren: await makeBot("Wren", ON_PAPER, SOLANA, { money: "paper" }),
    heron: await makeBot("Heron", WITH_MONEY, ETHER, {
      ...{ money: "real", series: ETHER, sharePercent: 40 },
    }),
  })

  return {
    world,
    says,
    ask,
    makeBot,
    /** Every leg, as an agent gets it. */
    bench: async (input: object = {}): Promise<StrategyBench> =>
      (await ask("bench_read", { most: 500, ...input })) as StrategyBench,
    /** As the page of the Lab asks: every leg, for a person. */
    async asPerson(): Promise<StrategyBench> {
      const [paper, real] = await Promise.all([
        world.tools.bot("paper"),
        world.tools.bot("real"),
      ])
      const read = await readLabBench({
        paper: { ...paper, caller: "person" },
        real: { ...real, caller: "person" },
      })
      if (!read.ok) throw new Error(read.problem)
      return read.value
    },
    makeBoth,
    /** The same, and the one with real money tells a stake. Before that the log of moves waits for it. */
    makeBothTell: async (): ReturnType<typeof makeBoth> => {
      const both = await makeBoth()
      await says(
        { id: both.heron, side: "real" },
        runOf(WITH_MONEY, ETHER, 0.35)
      )
      return both
    },
    /** Where a document of a bot lies. */
    fileOf: (bot: BotId, name: "control.json" | "status.json"): string =>
      `${botFolder(ownerOfBot(OWNER, bot))}${name}`,
    writeDown: ({ rule }: CatalogVersion, ...series: string[]) =>
      ask("candidate_write", {
        ...{ rule, series },
        claim: "It makes more than nothing a contract.",
      }),
    /** What the judge keeps: what each entry is at, in their order. One that is at its bar has earned its place. */
    async judge(...wealths: number[]): Promise<void> {
      const { entries } = await readCandidateList(world.tools.store)
      const ts = NOW + HOUR
      const judged = entries.map((entry, at) => {
        const wealth = wealths[at]
        if (wealth === undefined) throw new Error("Give each entry a wealth.")
        const bar = barAt(entry.place)
        const began = startJudgedCandidate(entry, null)
        const parts = began.test.parts.map(() => wealth)
        return {
          ...{ ...began, last: ts, test: { parts, seen: 30, refused: 0 } },
          earned:
            wealth < bar ? null : { ts, found: 0, isNew: true, wealth, bar },
        }
      })
      await candidateTestsDocument.save(world.tools.store, {
        ...startCandidateTests(),
        ...{ through: Date.UTC(2026, 11, 30), judged },
      })
    },
    /** A run with one contract on each of these days, every one of them won. None at all on no days. */
    async trade(
      { rule }: Pick<CatalogVersion, "rule">,
      series: string,
      {
        mode,
        bot,
        days,
        endedTs = NOW,
      }: {
        mode: "paper" | "live"
        bot: string
        days: number
        endedTs?: number
      }
    ): Promise<void> {
      const began = endedTs - days * DAY
      const at = (n: number) => began + n * DAY
      const tickers = Array.from(
        { length: days },
        (_, n) => `${series}-${mode.toUpperCase()}-${n.toString()}`
      )
      await saveBotHistory(world.test.db, OWNER, {
        run: run({
          id: newRunId(mode === "live", began, bot),
          ...{ mode, plan: planFor(rule) },
          ...{ startedTs: began, updatedTs: endedTs },
        }),
        fills: tickers.map((ticker, n) =>
          fill({ id: ticker, ticker, ts: at(n) })
        ),
      })
      if (days === 0) return
      await world.test.db.insert(outcomes).values(
        tickers.map((ticker, n) => ({
          ...outcome({ ticker, closeTs: at(n) + HOUR, result: "yes" }),
          recordedTs: NOW,
        }))
      )
    },
  }
}
