/**
 * The weeks that are sealed for agents (`@ktrader/live/jobs/seal`), asked for through every
 * capability that reads history, on made-up days: first while they are shut, and where it says
 * so once the result of the January test is recorded. What a person's page gets is asked
 * beside it. That no capability reads history past the seal:
 * `packages/platform-tests/src/sealed-readers.test.ts`.
 */
import { market, ruleWith } from "@ktrader/core/sim/testing"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase } from "@ktrader/db/testing/database"
import { LEAST_LOOKS, looksDocument } from "@ktrader/live/book-offers"
import { SEALED_WORDS } from "@ktrader/live/jobs/seal"
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

import {
  commit,
  readDay,
  readSetup,
  startRun,
} from "../../lib/backtest/server/service"
import { SIZES_LEFT_OUT } from "../../lib/backtest/left-out-sizes"
import { publishSample, sampleDays } from "../../lib/backtest/testing"
import { OWNER, testTools } from "../testing/tools"

import { type Asker, invoke } from "./invoke"

const seal = vi.hoisted(() => ({ result: null as string | null }))
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))
const lift = (): void => void (seal.result = "made up")
beforeEach(() => void (seal.result = null))

const DAY = 24 * 3_600_000
const BITCOIN = "btc-15m"
const FIRST = Date.UTC(2026, 10, 26)
const SEALED = Date.UTC(2026, 11, 6)
/** Ten open days, and the four that are sealed: 6 to 9 December. */
const DAYS = 14
const END = FIRST + DAYS * DAY
const RULE = ruleWith({ entry: { kind: "edge", minEdge: 0, odds: "model" } })
const LEFT_OUT = { first: "2026-12-06", last: "2026-12-09", days: 4 }

async function bench({
  dataset = BITCOIN,
  lockedFrom = END,
  /** Open days before the ten. */
  before = 0,
  openDb = undefined as Parameters<typeof testTools>[1],
} = {}) {
  const tools = testTools(OWNER, openDb)
  const days = sampleDays({
    firstDay: FIRST - before * DAY,
    days: DAYS + before,
    perDay: 24,
    withOdds: true,
  })
  const { shards } = await publishSample(tools.store, days, lockedFrom, dataset)
  const sealed = shards.filter(({ to }) => to > SEALED)
  expect(sealed).toHaveLength(4)
  const asker: Asker = { viewer: OWNER, tools, via: "mcp", conversation: null }
  const reads = vi.spyOn(tools.store, "read")
  return {
    tools,
    asker,
    sealed,
    person: { ...tools.backtest, caller: "person" as const },
    async ask(name: string, input: object) {
      const answer = await invoke(name, input, asker)
      if (!answer.ok)
        return { refused: answer.refusal.reason, error: answer.refusal.error }
      return (answer.value as { value: Record<string, unknown> }).value
    },
    /** Sealed days whose markets were loaded so far. */
    sealedReads: () =>
      reads.mock.calls.filter(([name]) =>
        sealed.some((shard) => name.includes(shard.name))
      ).length,
  }
}
type Bench = Awaited<ReturnType<typeof bench>>
const run = ({ ask }: Bench, input: object = {}, dataset = BITCOIN) =>
  ask("backtest_run", { dataset, rule: RULE, ...input })

describe("backtest_run", () => {
  it("leaves the sealed days out of a range that spans them, loads none and names them", async () => {
    const one = await bench()
    const answer = await run(one, {
      firstDay: "2026-12-03",
      lastDay: "2026-12-08",
    })
    expect(answer).toMatchObject({
      firstDay: "2026-12-03",
      lastDay: "2026-12-05",
      days: 3,
      sealedDaysLeftOut: {
        first: "2026-12-06",
        last: "2026-12-08",
        days: 3,
        why: SEALED_WORDS,
      },
    })
    expect(one.sealedReads()).toBe(0)
    // What was cut reads again: the record says that the run ended before the seal.
    expect(await one.ask("backtest_result", { run: answer.run })).toEqual(
      answer
    )
  })

  it("ends at the newest open day when no last day is named", async () => {
    const one = await bench()
    expect(await run(one)).toMatchObject({
      lastDay: "2026-12-05",
      sealedDaysLeftOut: LEFT_OUT,
    })
    expect(one.sealedReads()).toBe(0)
  })

  it("is refused when nothing but sealed days was asked for, and does not count", async () => {
    const one = await bench()
    expect(
      await run(one, { firstDay: "2026-12-06", lastDay: "2026-12-08" })
    ).toEqual({ refused: "sealed", error: SEALED_WORDS })
    expect((await readSetup(one.person)).datasets[0]?.tries).toBe(0)
    expect(one.sealedReads()).toBe(0)
  })

  it("reads them once the result of the January test is recorded", async () => {
    const one = await bench()
    lift()
    const answer = await run(one, {
      firstDay: "2026-12-03",
      lastDay: "2026-12-08",
    })
    expect(answer).toMatchObject({ lastDay: "2026-12-08", days: 6 })
    expect(answer).not.toHaveProperty("sealedDaysLeftOut")
    expect(one.sealedReads()).toBeGreaterThan(0)
  })

  it("reads the same days of another coin", async () => {
    const one = await bench({ dataset: "eth-15m" })
    expect(await run(one, {}, "eth-15m")).toMatchObject({
      lastDay: "2026-12-09",
    })
  })
})

describe("what the service hands an agent", () => {
  it("has no sealed day, by name neither", async () => {
    const one = await bench()
    const { backtest } = one.tools
    const [dataset] = (await readSetup(backtest)).datasets
    expect(dataset?.days.at(-1)?.day).toBe("2026-12-05")
    expect(dataset?.info).toMatchObject({ to: SEALED, markets: 10 * 24 })
    for (const { name } of one.sealed)
      expect(await readDay(backtest, BITCOIN, name, null)).toMatchObject({
        ok: false,
      })
    // Past the capability, with a period of its own.
    expect(
      await startRun(backtest, {
        ...{ datasetId: BITCOIN, locked: false, rule: RULE },
        ...{ reaction: { kind: "bot", delayMs: 0 }, from: SEALED, to: END },
      })
    ).toMatchObject({ ok: false })
    expect(one.sealedReads()).toBe(0)
  })

  it("leaves a person's page as it was", async () => {
    const one = await bench()
    const [dataset] = (await readSetup(one.person)).datasets
    expect(dataset?.days).toHaveLength(DAYS)
    expect(dataset).not.toHaveProperty("sealedDays")
    const ticket = await startRun(one.person, {
      ...{ datasetId: BITCOIN, locked: false, rule: RULE },
      ...{ reaction: { kind: "bot", delayMs: 0 }, from: SEALED, to: END },
    })
    expect(ticket).toMatchObject({ ok: true, value: { days: { length: 4 } } })
    const [first] = one.sealed
    expect(
      await readDay(one.person, BITCOIN, first?.name ?? "", null)
    ).toMatchObject({ ok: true })
  })
})

describe("backtest_look", () => {
  async function lookBench() {
    const database = await openTestDatabase()
    onTestFinished(() => database.close())
    await ensureSchema(database.db)
    const one = await bench({
      // From the day before the seal on, so that the locked weeks hold open and sealed days.
      lockedFrom: SEALED - DAY,
      openDb: () => Promise.resolve(database.db),
    })
    const saved = await commit(one.person, { name: "Final", rule: RULE })
    if (!saved.ok) throw new Error(saved.refusal.error)
    await run(one)
    const input = { dataset: BITCOIN, ruleId: saved.value.rule.id }
    return { ...one, look: () => one.ask("backtest_look", input) }
  }

  it("opens no sealed day for an agent, and the rule keeps its look for later", async () => {
    const one = await lookBench()
    expect(await one.look()).toMatchObject({
      refused: "not_done",
      error: expect.stringContaining(SEALED_WORDS) as string,
    })
    expect(one.sealedReads()).toBe(0)
    expect((await readSetup(one.person)).datasets[0]?.looks).toEqual([])
    lift()
    expect(await one.look()).toMatchObject({
      done: expect.stringContaining('"isLockedLook":true') as string,
    })
    expect(one.sealedReads()).toBeGreaterThan(0)
  })

  it("has its result withheld where one was made before the weeks were shut", async () => {
    const one = await lookBench()
    lift()
    const { done } = (await one.look()) as { done: string }
    const id = /"run":"([^"]+)"/.exec(done)?.[1]
    seal.result = null
    expect(await one.ask("backtest_result", { run: id })).toEqual({
      refused: "sealed",
      error: SEALED_WORDS,
    })
    const setup = JSON.stringify(await one.ask("backtest_setup", {}))
    expect(setup).toContain(SEALED_WORDS)
    const log = (await one.ask("approvals_list", {})) as {
      approvals: { capability: string; outcome: string | null }[]
    }
    expect(JSON.stringify(log)).not.toContain("isLockedLook")
    expect(JSON.stringify(log)).toContain(SEALED_WORDS)
    lift()
    expect(await one.ask("backtest_result", { run: id })).toMatchObject({
      isLockedLook: true,
    })
    expect(JSON.stringify(await one.ask("approvals_list", {}))).toContain(
      "isLockedLook"
    )
  })
})

it("backtest_setup names the sealed days and shows no result of a run that read them", async () => {
  const one = await bench()
  lift()
  await run(one, { firstDay: "2026-12-04", lastDay: "2026-12-08" })
  await run(one, { lastDay: "2026-12-05" })
  const read = async () =>
    (
      (await one.ask("backtest_setup", {})) as {
        datasets: { lastOpenDay: string; newestRuns: { end: unknown }[] }[]
      }
    ).datasets[0]
  const ends = (await read())?.newestRuns.map(({ end }) => end)
  expect(ends).not.toContain(SEALED_WORDS)
  seal.result = null
  const shut = await read()
  expect(shut).toMatchObject({
    lastOpenDay: "2026-12-05",
    sealedDays: LEFT_OUT,
  })
  // No count of a sealed day is in the total either.
  expect(shut).toMatchObject({ markets: 10 * 24 })
  // The newest first: the one that ended before the seal keeps its numbers.
  // Beside its sum stands that the sizes of order books are left out.
  const [before] = (ends ?? []) as { account: object }[]
  expect(before).toHaveProperty("account.endDollars")
  expect(shut?.newestRuns.map(({ end }) => end)).toEqual([
    {
      ...before,
      account: { sizesLeftOut: SIZES_LEFT_OUT, ...before?.account },
    },
    SEALED_WORDS,
  ])
})

it("the sums of a run that bought from sealed order books are withheld, and nothing else of it", async () => {
  const one = await bench({ before: 30 })
  // The sample's markets have a series of their own, which has no seal, so this run gets looks as
  // the runs on the morning of 1 January 2027 did. `book-offers.test.ts` has those that it must not get.
  const look = { size: 300, runs: ["paper-1"], closeTs: SEALED + 1 }
  await looksDocument(OWNER).save(one.tools.store, {
    ts: 1,
    looks: { TEST: Array.from({ length: LEAST_LOOKS }, () => look) },
  })
  const asked = { lastDay: "2026-12-05", lastDays: 40 }
  const looksOf = (answer: unknown) =>
    (
      answer as {
        account: { kScores: { restsOn: { looksAtOrderBooks: unknown } } }
      }
    ).account.kScores.restsOn.looksAtOrderBooks
  lift()
  const had = await run(one, asked)
  expect(looksOf(had)).toBe(LEAST_LOOKS)
  const input = { run: (had as { run: string }).run }
  expect(looksOf(await one.ask("backtest_result", input))).toBe(LEAST_LOOKS)
  seal.result = null
  expect(await one.ask("backtest_result", input)).toEqual({
    ...had,
    account: SEALED_WORDS,
    checks: SEALED_WORDS,
  })
  const { datasets } = (await one.ask("backtest_setup", {})) as {
    datasets: { newestRuns: { end: { account: unknown } }[] }[]
  }
  expect(
    datasets[0]?.newestRuns.map(({ end }) => end.account === SEALED_WORDS)
  ).toEqual([true])
})

it("the journal, the lab and the strategies say that the weeks are left out, until they are open", async () => {
  const one = await bench()
  const asked: [name: string, input: object][] = [
    ["journal_read", {}],
    ["lab_read", {}],
    ["strategies_list", {}],
    ["strategies_record", {}],
  ]
  for (const [name, input] of asked)
    expect(await one.ask(name, input), name).toMatchObject({
      sealed: SEALED_WORDS,
    })
  lift()
  for (const [name, input] of asked)
    expect(await one.ask(name, input), name).not.toHaveProperty("sealed")
})

it("a sum of money says that it is too large while order-book sizes are left out", async () => {
  const one = await bench({ before: 30 })
  const done = await run(one, { lastDay: "2026-12-05", lastDays: 40 })
  const note = { sizesLeftOut: SIZES_LEFT_OUT }
  expect(done).toMatchObject({ account: note })
  const input = { run: (done as { run: string }).run }
  expect(await one.ask("backtest_result", input)).toMatchObject({
    account: note,
  })
  expect(await one.ask("backtest_setup", {})).toMatchObject({
    datasets: [{ newestRuns: [{ end: { account: note } }] }],
  })
  // Another coin has its sizes, where they were measured.
  const ether = await bench({ dataset: "eth-15m", before: 30 })
  const other = await run(
    ether,
    { lastDay: "2026-12-05", lastDays: 40 },
    "eth-15m"
  )
  expect(other).toHaveProperty("account.endDollars")
  expect(other).not.toHaveProperty("account.sizesLeftOut")
})

describe("a contract by its ticker", () => {
  const CLOSED = "KXBTC15M-26DEC281415-15"
  const OPEN = "KXBTC15M-26DEC281430-30"
  const draw = (ticker: string) => ({
    title: "Contract",
    minutes: 60,
    panes: [
      {
        series: [
          { data: "contract_price", ticker },
          { data: "kalshi_odds", ticker },
        ],
      },
    ],
  })

  it("is not asked for when it is over and sealed, and is when it is open or of another coin", async () => {
    const one = await bench()
    const { rest } = one.tools
    const asked = [vi.spyOn(rest, "markets"), vi.spyOn(rest, "trades")]
    const candles = vi.spyOn(rest, "candles")
    for (const [name, input] of [
      ["market_read", { ticker: CLOSED, trades: 10 }],
      ["chart_draw", draw(CLOSED)],
    ] as const)
      expect(await one.ask(name, input)).toMatchObject({ error: SEALED_WORDS })
    for (const call of [...asked, candles]) expect(call).not.toHaveBeenCalled()

    for (const ticker of [OPEN, CLOSED.replace("BTC", "ETH")]) {
      expect(await one.ask("market_read", { ticker, trades: 0 })).toMatchObject(
        { refused: "no_market" }
      )
      await one.ask("chart_draw", draw(ticker))
    }
    expect(candles).toHaveBeenCalledTimes(2)
    lift()
    expect(
      await one.ask("market_read", { ticker: CLOSED, trades: 0 })
    ).toMatchObject({ refused: "no_market" })
  })

  it("is looked up when its name does not say that it was short, and is then kept too", async () => {
    const one = await bench()
    const { rest } = one.tools
    // A made-up name. Only the times say that it ran for 15 minutes.
    const ticker = "KXQUICKPICK-26DEC281415-X"
    const closeTs = Date.UTC(2026, 11, 28, 19, 15)
    const PRICES = { bid: 4_900, bidQty: 1, ask: 5_100, askQty: 1, last: null }
    const open = (minutes: number) => ({
      spec: market({ ticker, openTs: closeTs - minutes * 60_000, closeTs }),
      quote: { ...PRICES, ticker, ts: closeTs },
      volume: 0,
      openInterest: 0,
    })
    const rows = vi.spyOn(rest, "markets")
    const candles = vi.spyOn(rest, "candles")
    rows.mockResolvedValue([open(15)])
    for (const [name, input] of [
      ["market_read", { ticker, trades: 0 }],
      ["chart_draw", draw(ticker)],
    ] as const)
      expect(await one.ask(name, input), name).toMatchObject({
        error: expect.stringContaining(SEALED_WORDS) as string,
      })
    expect(candles).not.toHaveBeenCalled()
    rows.mockResolvedValue([open(60)])
    expect(await one.ask("market_read", { ticker, trades: 0 })).toMatchObject({
      ticker,
    })
  })
})
