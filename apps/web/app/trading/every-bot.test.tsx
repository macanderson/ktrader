/**
 * Two bots with real money and three on paper: whether Home, the market pages, the strategies, the
 * proposals and the hourly record find what each of the five did, and whether an agent gets
 * nothing of the paper bots that can be in a blind test.
 */
import { DEFAULT_LIMITS, planFor, type Rule } from "@ktrader/core"
import { type ListedBot, OLD_BOTS } from "@ktrader/core/bots/list"
import { newRunId } from "@ktrader/core/bots/run-id"
import type { PlanLeg } from "@ktrader/core/plan-legs"
import { bodyHash, findVersion } from "@ktrader/core/strategy/catalog"
import {
  assignSet,
  changeBotList,
  ownerOfBot,
  saveBotHistory,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { outcomes } from "@ktrader/db/schema"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { fill, outcome } from "@ktrader/db/testing/samples"
import { EVERY_CONTRACT } from "@ktrader/kalshi/contract-choice"
import { SERIES_FACTS } from "@ktrader/kalshi/contract-kinds"
import { systemClock } from "@ktrader/live/clock"
import { runTrack } from "@ktrader/live/jobs/track"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"
import { renderToStaticMarkup } from "react-dom/server"
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"

import { NoProposals } from "@/components/strategies/no-proposals"
import { TrackRecord } from "@/components/strategies/record"
import { ContractView } from "@/components/views/contract"
import { HomeView } from "@/components/views/home"
import { MarketList } from "@/components/views/markets"

import { invoke } from "../../server/capabilities/invoke"
import { NOW, OWNER, testTools } from "../../server/testing/tools"
import type { BotTools } from "../api/bot/service"
import { type BotSide, MODES_OF } from "../bot/side"
import { readEverything, readStrategiesPage } from "../strategies/load"
import { readTracks } from "../strategies/tracks"
import { readContract, readTrading } from "./load"

vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))
// The page keeps what it came with: nothing is asked again in a test.
vi.mock("@/lib/fresh", () => ({
  useFresh: <T,>(_: string, first: T) => ({ value: first, problem: null }),
}))

const HOUR = 3_600_000
const DAY = 24 * HOUR
const ruleOf = (id: string): Rule => {
  const found = findVersion(id)
  if (!found) throw new Error(`The test needs ${id}.`)
  return found.rule
}
const ON_DUTY = ruleOf("learned-odds@4")
const BETTER = ruleOf("learned-odds@12")
const [ETHER, SOLANA] = ["KXETH15M", "KXSOL15M"] as const

const listed = (
  id: string,
  name: string,
  more: Partial<ListedBot> = {}
): ListedBot => ({
  ...{ id, name, side: "paper", series: null, share: null },
  ...{ version: null, createdTs: NOW - 9 * DAY, archivedTs: null },
  ...more,
})
/** Real money trades a series with one bot alone, and any number of paper bots can trade the same market. */
const BOTS: readonly { bot: ListedBot; series: string }[] = [
  ...OLD_BOTS.map((bot) => ({ bot, series: ETHER })),
  {
    bot: listed("b0000r", "Solana", {
      ...{ side: "real", series: SOLANA, share: 0 },
    }),
    series: SOLANA,
  },
  { bot: listed("b0000p", "Heron"), series: ETHER },
  { bot: listed("b0000q", "Egret"), series: ETHER },
]
const ALL = ["real", "b0000r", "paper", "b0000p", "b0000q"]
const SEEN_BY_AGENTS = ["real", "b0000r", "paper"]
/** What a blind test would give away: the other paper bots by id and by name. */
const HIDDEN = /b0000[pq]|Heron|Egret/

let test: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())
beforeEach(() => startOver(test))

const factsOf = (series: string) => {
  const facts = SERIES_FACTS.find((one) => one.series === series)
  if (!facts) throw new Error(`No ${series}.`)
  return facts
}

/** Each of these bots was given the same strategy and won one trade with it an hour ago. */
async function desk(bots = BOTS) {
  const tools = testTools(OWNER, () => Promise.resolve(test.db))
  const { store } = tools
  await changeBotList(store, OWNER, () => bots.map(({ bot }) => bot))
  for (const { bot, series } of bots) {
    const leg: PlanLeg = {
      ...{ id: "one", rule: ON_DUTY },
      markets: [{ series, share: 0.5, grows: true }],
    }
    await assignSet(store, ownerOfBot(OWNER, bot), NOW - DAY, [leg])
    const id = newRunId(
      bot.side === "real",
      NOW - DAY,
      bot.id === bot.side ? undefined : bot.id
    )
    await saveBotHistory(test.db, OWNER, {
      run: {
        ...{ id, mode: bot.side === "real" ? "live" : "paper" },
        ...{ plan: planFor(ON_DUTY), limits: DEFAULT_LIMITS },
        ...{ limitChanges: [], startedTs: NOW - DAY, updatedTs: NOW },
        ...{ endedTs: null, stopReason: null, pnl: 0, fees: 0 },
      },
      ...{ orders: [], equity: [] },
      fills: [
        fill({ id: `${id}-1`, ticker: `${series}-EVERY-1`, ts: NOW - HOUR }),
      ],
    })
  }
  await test.db.insert(outcomes).values(
    [ETHER, SOLANA].map((series) => ({
      ...outcome({ ticker: `${series}-EVERY-1`, result: "yes" }),
      recordedTs: NOW,
    }))
  )
  for (const series of [ETHER, SOLANA])
    await saveStrategies(store, OWNER, series, {
      through: NOW,
      versions: [[ON_DUTY, 15] as const, [BETTER, 16] as const].map(
        ([rule, wins]) => ({
          ...{ hash: bodyHash(rule), from: NOW - 30 * DAY },
          days: sampleDays(NOW, 30, 20, 7_000, () => wins),
        })
      ),
    })
  const as = async (
    caller: BotTools["caller"]
  ): Promise<Record<BotSide, BotTools>> => ({
    paper: { ...(await tools.bot("paper")), caller },
    real: { ...(await tools.bot("real")), caller },
  })
  const ask = async (name: string, input = {}) => {
    const answer = await invoke(name, input, {
      ...{ viewer: OWNER, tools, via: "mcp", conversation: null },
    })
    if (!answer.ok || answer.value.kind !== "done")
      throw new Error(`No answer of ${name}.`)
    return answer.value.value
  }
  return { tools, as, ask }
}

/** In the order of `ALL`. */
const inOrder = (ids: Iterable<string | undefined>): (string | undefined)[] =>
  [...ids].sort((a, b) => ALL.indexOf(a ?? "") - ALL.indexOf(b ?? ""))

/** The bots that each place finds, for whoever asks. */
async function foundBy(bots: Record<BotSide, BotTools>) {
  const [home, ether, solana, all, page, record] = await Promise.all([
    readTrading(bots),
    readContract(bots, factsOf(ETHER)),
    readContract(bots, factsOf(SOLANA)),
    readEverything(bots),
    readStrategiesPage(bots),
    readTracks(bots.paper),
  ])
  const row = all.byHash.get(bodyHash(ON_DUTY))
  return {
    home,
    page,
    places: {
      lines: inOrder(
        home.contracts.flatMap(({ lines }) =>
          lines.flatMap(({ bot, live }) => (live?.trades === 1 ? [bot] : []))
        )
      ),
      trades: inOrder(
        [ether, solana].flatMap(
          (one) => one?.trades.map(({ bot }) => bot) ?? []
        )
      ),
      duty: inOrder(row?.duty.map(({ bot }) => bot) ?? []),
      readings: inOrder(
        all.bots.flatMap(({ id, reading }) => (reading ? [id] : []))
      ),
      proposals: inOrder(page.proposals.map(({ bot }) => bot?.id)),
      record: inOrder(
        (record.tracks ?? []).flatMap(({ bot, live }) =>
          live.trades === 1 ? [bot] : []
        )
      ),
    },
  }
}

const places = (ids: string[]) => ({
  ...{ lines: ids, trades: ids, duty: ids },
  ...{ readings: ids, proposals: ids, record: ids },
})

it("finds the trades of all five bots in every place, and adds no other paper bot to the number for paper", async () => {
  const { tools, as } = await desk()
  const write = () =>
    runTrack({
      ...{ store: tools.store, viewer: OWNER, modes: MODES_OF },
      ...{ openDb: tools.openDb, deadline: NOW + 60_000 },
      clock: { ...systemClock, now: tools.now },
    })
  expect((await write()).did.problem).toBeNull()

  const person = await foundBy(await as("person"))
  expect(person.places).toEqual(places(ALL))
  const { bots, contracts, problems } = person.home
  expect(problems).toEqual([])
  // Both bots with real money together, and the main paper bot alone.
  expect(bots.real).toMatchObject({ bots: 2, returns: { all: { trades: 2 } } })
  expect(bots.paper).toMatchObject({ bots: 1, returns: { all: { trades: 1 } } })
  expect(bots.real.returns.all.pnl).toBe(2 * bots.paper.returns.all.pnl)
  expect(bots.real.pulse.all.metrics.trades.value).toBe(2)
  const on = (series: string) =>
    contracts.find(({ facts }) => facts.series === series)?.sides
  expect(on(ETHER)).toMatchObject({
    real: { bot: "real", duty: "assigned", returns: { all: { trades: 1 } } },
    paper: { bot: "paper", duty: "assigned", returns: { all: { trades: 1 } } },
  })
  expect(on(SOLANA)).toMatchObject({
    real: { bot: "b0000r", duty: "assigned", returns: { all: { trades: 1 } } },
    paper: { duty: null, returns: { all: { trades: 0 } } },
  })
  // Nobody runs them here, and the page of a market says it of the bot that it links to.
  expect(on(SOLANA)?.real).toMatchObject({ isTrading: false })
  expect(on(SOLANA)?.real.dot).not.toBe("live")
  // The page of a market names the others beside the number for paper.
  const ether = await readContract(await as("person"), factsOf(ETHER))
  const here = ether?.strategies.find(({ hash }) => hash === bodyHash(ON_DUTY))
  expect(here?.sides.paper).toMatchObject({ bot: "paper", live: { trades: 1 } })
  expect(here?.others?.map(({ name }) => name)).toEqual(["Heron", "Egret"])
  // Their days are not sent to the page, which draws the sum of those that count.
  for (const { bot, curve } of person.page.tracks ?? [])
    expect(curve.length > 0, bot).toBe(SEEN_BY_AGENTS.includes(bot))

  const agent = await foundBy(await as("agent"))
  expect(agent.places).toEqual(places(SEEN_BY_AGENTS))
  expect(agent.home.bots.paper.returns).toEqual(bots.paper.returns)
})

it("tells an agent nothing of another paper bot, unless it names it", async () => {
  const { tools, ask } = await desk()
  await runTrack({
    ...{ store: tools.store, viewer: OWNER, modes: MODES_OF },
    ...{ openDb: tools.openDb, deadline: NOW + 60_000 },
    clock: { ...systemClock, now: tools.now },
  })
  for (const [name, input] of [
    ["trading_overview", {}],
    ["trading_overview", { contract: ETHER }],
    ["strategies_list", {}],
    ["strategies_record", {}],
    ["strategies_record", { money: "paper" }],
  ] as const) {
    const told = JSON.stringify(await ask(name, input))
    expect(told, name).not.toMatch(HIDDEN)
    expect(told.length, name).toBeGreaterThan(200)
  }
  expect(await ask("strategies_record", { of: "b0000r" })).toMatchObject({
    strategies: [{ bot: "b0000r", money: "real", series: SOLANA, trades: 1 }],
  })
  expect(await ask("strategies_record", { of: "b0000q" })).toMatchObject({
    strategies: [{ bot: "b0000q", money: "paper", trades: 1 }],
  })
  // The call that carries a proposal out names the bot that it is for.
  const list = JSON.stringify(await ask("strategies_list"))
  expect(list).toContain('"bot":"b0000r"')
})

it("proposes nothing to a paper bot that was made for one version, and keeps what a bot that was put away traded", async () => {
  const { as } = await desk(
    BOTS.map(({ bot, series }) => ({
      series,
      bot:
        bot.id === "b0000p"
          ? { ...bot, version: "learned-odds@4" }
          : bot.id === "b0000q"
            ? { ...bot, archivedTs: NOW - HOUR }
            : bot,
    }))
  )
  const { places: found, page } = await foundBy(await as("person"))
  expect(found).toMatchObject({
    ...{ lines: ALL, trades: ALL },
    duty: ["real", "b0000r", "paper", "b0000p"],
    readings: ["real", "b0000r", "paper", "b0000p"],
    proposals: ["real", "b0000r", "paper"],
  })
  expect(page.noProposals.map(({ bot }) => bot?.id)).not.toContain("b0000p")
})

/** The words of a page, without what stands behind an icon. */
const words = (page: React.ReactElement): string =>
  renderToStaticMarkup(page)
    .replace(/<div data-explain="[^"]*">.*?<\/div>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")

it("shows the other bots by name on the pages, and every page of a backend that names none", async () => {
  const { tools, as } = await desk()
  await runTrack({
    ...{ store: tools.store, viewer: OWNER, modes: MODES_OF },
    ...{ openDb: tools.openDb, deadline: NOW + 60_000 },
    clock: { ...systemClock, now: tools.now },
  })
  const bots = await as("person")
  const facts = factsOf(ETHER)
  const [home, contract, page] = await Promise.all([
    readTrading(bots),
    readContract(bots, facts),
    readStrategiesPage(bots),
  ])
  if (!contract) throw new Error("No contract.")
  const pages = (
    trading: typeof home,
    one: typeof contract,
    tracks: React.ComponentProps<typeof TrackRecord>["tracks"]
  ) => ({
    home: words(<HomeView first={trading} />),
    contract: words(<ContractView first={one} facts={facts} live={null} />),
    markets: words(<MarketList contracts={trading.contracts} />),
    record: words(<TrackRecord tracks={tracks} choice={EVERY_CONTRACT} />),
  })

  const now = pages(
    home,
    contract,
    page.tracks?.filter(({ side }) => side === "paper") ?? null
  )
  expect(now.home).toContain("0 of 2 bots trade")
  expect(now.contract).toMatch(
    /Also on paper: Heron assigned, [^·]+ in 1 trade · Egret assigned/
  )
  expect(now.contract).toContain("Paper, Heron ·")
  expect(now.record).toContain("Bot: Heron")
  expect(now.record).not.toContain("Bot: Paper")

  // What a backend from before this change sends: two bots, and none of the new fields.
  const two = ({ bot }: { bot?: string }) => bot === "real" || bot === "paper"
  const without = <T extends object>(value: T, ...keys: string[]): T =>
    Object.fromEntries(
      Object.entries(value).filter(([key]) => !keys.includes(key))
    ) as T
  const older = <T extends (typeof home.contracts)[number]>(one: T): T => ({
    ...without(one, "others"),
    sides: {
      real: without(one.sides.real, "bot", "dot", "isTrading"),
      paper: without(one.sides.paper, "bot", "dot", "isTrading"),
    },
    lines: one.lines.filter(two).map((line) => without(line, "bot", "name")),
  })
  const both = {
    real: without(home.bots.real, "bots", "trading"),
    paper: without(home.bots.paper, "bots", "trading"),
  }
  const before = pages(
    { ...home, bots: both, contracts: home.contracts.map(older) },
    {
      ...contract,
      bots: both,
      contract: older(contract.contract),
      strategies: contract.strategies.map((one) => without(one, "others")),
      trades: contract.trades
        .filter(two)
        .map((trade) => without(trade, "bot", "name")),
    },
    page.tracks
      ?.filter((track) => track.bot === "paper")
      .map((track) => without(track, "bot", "name")) ?? null
  )
  expect(before.home).not.toContain("bots trade")
  expect(before.contract).toContain("Paper ·")
  expect(before.contract).not.toContain("Also")
  expect(before.record).toContain("Ethereum")
  expect(before.record).not.toContain("Bot:")
})

it("says for which bot nothing is suggested, by its name", async () => {
  // Nothing was tested, so no version can be compared with the one on duty.
  const { tools, as } = await desk()
  const { documents } = await tools.store.list("strategies/")
  await tools.store.remove(documents.map(({ name }) => name))
  const { noProposals } = await readStrategiesPage(await as("person"))
  expect(inOrder(new Set(noProposals.map(({ bot }) => bot?.id)))).toEqual(ALL)
  const text = words(<NoProposals noProposals={noProposals} proposals={[]} />)
  for (const name of ["Solana", "Heron", "the real-money bot", "the paper bot"])
    expect(text).toContain(name)
})
