/** The whole program on made-up weeks in a store: what it finds, and what it never reads. */
import type { BotStatus } from "@ktrader/core"
import { addBot } from "@ktrader/core/bots/list"
import { createRandom } from "@ktrader/core/testing/random"
import {
  changeBotList,
  type DocumentStore,
  memoryStore,
  ownerOfBot,
  readSignals,
  turnHourOf,
  updateDocument,
  writeBotStatus,
} from "@ktrader/db"
import { mergeTurns } from "@ktrader/db/bot-turns"
import { run } from "@ktrader/db/testing/samples"
import { gzipSync } from "node:zlib"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { ArchivedMarket } from "../jobs/archive"
import { addLines, addSignals, OWNER } from "../testing/bot-log"
import { runPredictions } from "./run"
import {
  DAY,
  FIRST,
  madeRow,
  type Paper,
  saveRows,
  timedOrders,
} from "./testing"

const HOUR = DAY / 24
const PAPER: Paper = { id: "paper", side: "paper" }
/** A made-up bot under a made-up blind test. */
const BLIND: Paper = { id: "b0000x", side: "paper" }
const UNTIL = FIRST + 7 * DAY
const WEEK = { from: "2026-12-14", until: "2026-12-21" }

let store: DocumentStore
beforeEach(async () => {
  store = memoryStore()
  await changeBotList(store, OWNER, (bots) =>
    addBot(bots, {
      ...{ ...BLIND, name: "Under test", series: null, share: null },
      ...{ version: null, createdTs: FIRST },
    })
  )
})

async function start(
  command: string,
  over: Partial<Parameters<typeof runPredictions>[0]> = {}
) {
  const said: Record<string, unknown>[] = []
  const problems = await runPredictions({
    ...{ store, viewer: OWNER, now: UNTIL + DAY, command, values: WEEK },
    ...{ blind: { bots: [BLIND.id] }, deletedRuns: [] },
    say: (line) => said.push(line as Record<string, unknown>),
    ...over,
  })
  return { said, problems }
}
/** The status says how long the log is. */
async function note(bot: Paper): Promise<void> {
  const owner = ownerOfBot(OWNER, bot)
  const { seq = 0, hash = "" } = (await readSignals(store, owner)).at(-1) ?? {}
  await writeBotStatus(store, owner, {
    ...{ runId: "run-1", heartbeatTs: FIRST, revision: 1, mode: "paper" },
    ...{ state: "running", stopReason: null, note: "", limits: run().limits },
    ...{ cash: 0, atRisk: 0, pnlToday: 0, pnlTotal: 0, feesTotal: 0 },
    ...{ drawdown: 0, armedUntil: null, rule: null, problem: null },
    shift: {
      ...{ holder: "s", startedTs: FIRST, endsTs: null, leaseUntil: FIRST },
    },
    ...{ signals: { seq, hash }, openOrders: [], positions: [] },
  } satisfies BotStatus)
}
/** The closes of every hour of the week but the first. */
const closes = Array.from(
  { length: 7 * 24 - 1 },
  (_, n) => FIRST + (n + 1) * HOUR
)

describe("check", () => {
  it("makes 1,000 rows again and finds nothing wrong with a whole log", async () => {
    const rows = closes.flatMap((close, n) =>
      Array.from({ length: 7 }, (_, minute) =>
        madeRow(close, {
          ...{ leftMs: (minute + 2) * 60_000, average: 2_990 + (n % 20) },
          bid: 2_000 + 800 * minute,
        })
      )
    )
    await saveRows(store, PAPER, rows)
    const { said, problems } = await start("check")
    expect(problems).toEqual([])
    expect(said).toMatchObject([
      {
        ...{ bot: "paper", rows: rows.length, turns: rows.length },
        ...{ turnsWithoutRow: 0, savedAfterClose: 0, twice: 0 },
        rebuilt: { tried: 1_000, same: 1_000, unknown: 0 },
      },
    ])
  })

  it("finds the row of a long turn, also when it was decided near its end", async () => {
    const [close = 0] = closes
    // Turns of a quarter of an hour: at once, after a while, and in the last seconds.
    const rows = [0, 200_000, 890_000].map((late, n) => {
      const turn = close - (n + 1) * 900_000
      return madeRow(close, {
        ...{ leftMs: close - turn - late, turn, outcome: "fair" },
      })
    })
    await saveRows(store, PAPER, rows)
    const { said, problems } = await start("check")
    expect(said).toMatchObject([{ turns: 3, turnsWithoutRow: 0 }])
    expect(problems).toEqual([])
  })

  it("does not take a row for that of another turn, or of another outcome", async () => {
    const [close = 0] = closes
    const row = madeRow(close, { outcome: "fair" })
    await saveRows(store, PAPER, [row])
    const turn = { runId: "run-1", leg: null, ticker: row.ticker }
    await updateDocument(
      store,
      turnHourOf(ownerOfBot(OWNER, PAPER), FIRST),
      (saved) =>
        mergeTurns(saved ?? { runs: {} }, [
          { ...turn, turn: (row.turn ?? 0) - 60_000, outcome: "fair" },
          { ...turn, turn: (row.turn ?? 0) + 60_000, outcome: "bought" },
        ])
    )
    expect((await start("check")).said).toMatchObject([
      { turns: 3, turnsWithoutRow: 2 },
    ])
  })

  it("names every fault: a turn and a purchase without a row, other odds, other inputs, a row that came too late", async () => {
    const [a = 0, b = 0, c = 0, d = 0, e = 0] = closes
    const good = madeRow(a)
    await saveRows(store, PAPER, [
      good,
      madeRow(b, { blended: 0.123 }),
      madeRow(c, { inputsHash: "another" }),
      madeRow(e, { modelVersion: "engine-0" }),
    ])
    await saveRows(store, PAPER, [madeRow(d)], HOUR)
    // A turn that no row is about, and one that nobody saw.
    const turn = { runId: "run-1", leg: null, ticker: good.ticker }
    await updateDocument(
      store,
      turnHourOf(ownerOfBot(OWNER, PAPER), FIRST),
      (saved) =>
        mergeTurns(saved ?? { runs: {} }, [
          { ...turn, turn: a - 20 * 60_000, outcome: "fair" },
          { ...turn, turn: a - 21 * 60_000, outcome: "off" },
        ])
    )
    await addSignals(store, [{ ticker: good.ticker, closeTs: a }])
    await note(PAPER)

    const { said, problems } = await start("check")
    expect(said).toMatchObject([
      {
        ...{ rows: 5, turns: 6, turnsWithoutRow: 1 },
        ...{ orders: 1, ordersWithoutRow: 1, savedAfterClose: 1 },
        rebuilt: { tried: 4, same: 2, hash: 1, odds: 1, unknown: 1 },
      },
    ])
    expect(problems).toHaveLength(5)
    expect(problems[0]).toBe("paper: 1 turns have no row.")
  })

  it("leaves out sealed markets, their turns and their purchases, and says so", async () => {
    const sealed = madeRow(FIRST + HOUR, {
      ...{ series: "KXBTC15M", ticker: "KXBTC15M-26DEC132000-00" },
    })
    await saveRows(store, PAPER, [sealed, madeRow(FIRST + 2 * HOUR)])
    await addSignals(store, [
      { ticker: sealed.ticker, closeTs: sealed.closeTs },
    ])
    await note(PAPER)
    const { said } = await start("check")
    expect(said).toMatchObject([
      { rows: 1, turns: 1, orders: 0, sealed: expect.any(String) as string },
    ])
    expect(JSON.stringify(said)).not.toContain("KXBTC15M")
  })

  it("counts nothing of a run that was deleted", async () => {
    await saveRows(store, PAPER, [madeRow(FIRST + HOUR)])
    const { said, problems } = await start("check", { deletedRuns: ["run-1"] })
    expect(said).toEqual([])
    expect(problems).toEqual(["No bot wrote a row in these days."])
  })
})

describe("a bot under a blind test", () => {
  beforeEach(async () => {
    await saveRows(store, BLIND, [madeRow(FIRST + HOUR)])
    await addLines(store, timedOrders([FIRST, FIRST + DAY], 100), BLIND)
    await note(BLIND)
  })

  it("is in no answer, and nothing of it is read", async () => {
    await saveRows(store, PAPER, [madeRow(FIRST + HOUR)])
    const [read, list] = [vi.spyOn(store, "read"), vi.spyOn(store, "list")]
    for (const command of ["check", "score", "delays"]) {
      const values = { ...WEEK, moved: "2026-12-17" }
      const { said } = await start(command, { values })
      expect(JSON.stringify(said)).not.toContain(BLIND.id)
    }
    const names = [...read.mock.calls, ...list.mock.calls].map(([name]) => name)
    expect(names.length).toBeGreaterThan(5)
    expect(names.filter((name) => name.includes(BLIND.id))).toEqual([])
  })

  it("is refused when somebody asks for it by name", async () => {
    await expect(
      start("check", { values: { ...WEEK, bot: [BLIND.id] } })
    ).rejects.toThrow("before the blind test is")
  })

  it("stops everything when nobody says which bots it is about", async () => {
    const read = vi.spyOn(store, "read")
    for (const blind of [undefined, null, {}, [BLIND.id], { bots: "none" }])
      await expect(start("check", { blind })).rejects.toThrow("blind test")
    expect(read).not.toHaveBeenCalled()
    // A slip in a name would leave the right bot open.
    await expect(
      start("check", { blind: { bots: ["b0000y"] } })
    ).rejects.toThrow("There is no bot b0000y")
  })
})

describe("score", () => {
  it("scores the days of the close with the official results, and counts events without one", async () => {
    const random = createRandom(4)
    const rows = closes.map((close) =>
      madeRow(close, { average: 2_995 + 10 * random.uniform() })
    )
    await saveRows(store, PAPER, rows)
    // The archive has six of the seven days.
    for (let day = FIRST; day < UNTIL - DAY; day += DAY) {
      const name = new Date(day).toISOString().slice(0, 10)
      const markets = rows
        .filter(({ closeTs }) => closeTs > day && closeTs <= day + DAY)
        .map(({ ticker, event, openTs, closeTs, blended }): ArchivedMarket => ({
          ...{ ticker, eventTicker: event, kind: "above", title: "Made up" },
          ...{ openTs, closeTs, floorStrike: 3_000, capStrike: null },
          ...{ settledAt: null, volume: 0, openInterest: 0, minutes: [] },
          result: (blended ?? 0) > 0.5 ? "yes" : "no",
        }))
      await store.write(
        `archive/KXETHD/${name}.json.gz`,
        gzipSync(
          JSON.stringify({ series: "KXETHD", day: name, savedTs: 1, markets })
        )
      )
    }
    const { said, problems } = await start("score")
    expect(problems).toEqual([])
    expect(said).toHaveLength(1)
    const [score] = said as unknown as {
      model: string
      unsettled: number
      lines: { id: string; days: number; events: number; verdict: string }[]
    }[]
    expect(score).toMatchObject({ model: "engine@engine-1", unsettled: 23 })
    expect(score?.lines).toHaveLength(22)
    expect(score?.lines[0]).toMatchObject({ days: 6, events: 144 })
    const coin = score?.lines.find(({ id }) => id === "coin_ETH")
    expect(coin).toMatchObject({ events: 144, verdict: "better" })
  })

  it("does not take Kalshi's price for odds of ours", async () => {
    await saveRows(store, PAPER, [
      madeRow(FIRST + HOUR, { state: "fallback", why: "no_own_odds" }),
    ])
    expect((await start("score")).problems).toEqual([
      "There is nothing to score.",
    ])
  })
})

describe("delays", () => {
  const days = (from: number): number[] =>
    Array.from({ length: 7 }, (_, n) => FIRST + (from + n) * DAY)
  const values = {
    ...{ from: "2026-12-14", until: "2026-12-29" },
    moved: "2026-12-21T12:00:00Z",
  }
  const compare = async (afterMs: number) => {
    await addLines(store, [
      ...timedOrders(days(0), 200),
      // The day of the change belongs to neither week.
      ...timedOrders([FIRST + 7 * DAY], 9_000),
      ...timedOrders(days(8), afterMs, { seed: 5 }),
    ])
    await note(PAPER)
    return start("delays", { values, now: FIRST + 20 * DAY })
  }

  it("says not later when the week after is like the week before", async () => {
    const { said, problems } = await compare(200)
    expect(problems).toEqual([])
    expect(said).toMatchObject([
      {
        ...{ bot: "paper", before: { days: 7, orders: 280 } },
        ...{ after: { days: 7, orders: 280 } },
        ...{ middle: { verdict: "not_later" } },
        slowestTenth: { verdict: "not_later" },
      },
    ])
  })

  it("says later, and by how much, when orders are", async () => {
    const { said, problems } = await compare(260)
    expect(said).toMatchObject([{ middle: { verdict: "later" } }])
    expect(problems).toHaveLength(2)
    expect(problems[0]).toMatch(
      /^paper: The middle order leaves (5|6)\d ms later/
    )
  })
})

it("takes whole days that are over and no others", async () => {
  for (const values of [
    {},
    { from: "2026-12-14T01:00:00Z", until: "2026-12-21" },
    { from: "2026-12-21", until: "2026-12-14" },
    { from: "2026-12-14", until: "2027-02-01" },
  ])
    await expect(start("check", { values })).rejects.toThrow(/--from/)
  await expect(start("other")).rejects.toThrow("Say `check`")
})
