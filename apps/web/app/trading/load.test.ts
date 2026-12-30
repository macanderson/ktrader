import { type BotStatus, DEFAULT_LIMITS, planFor } from "@ktrader/core"
import { bodyHash, findVersion } from "@ktrader/core/strategy/catalog"
import {
  assignRule,
  type DocumentStore,
  memoryStore,
  NO_SIGNALS,
  saveBotHistory,
  writeBotStatus,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { outcomes } from "@ktrader/db/schema"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { fill, outcome } from "@ktrader/db/testing/samples"
import { SERIES_FACTS } from "@ktrader/kalshi/contract-kinds"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import type { BotTools } from "../api/bot/service"
import type { BotSide } from "../bot/side"
import {
  contractId,
  contractName,
  contractPath,
  contractWith,
} from "./contracts"
import { readContract, readTrading } from "./load"
import { activeContracts, type ContractTrading } from "./model"

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Two in the afternoon in New York. */
const NOW = Date.UTC(2025, 2, 14, 18)
const RULE = findVersion("learned-odds@12")?.rule
if (!RULE) throw new Error("The test needs learned-odds@12.")
const HASH = bodyHash(RULE)

let test: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())

const toolsFor = (
  userId: string,
  store: DocumentStore,
  hasDatabase = true
): Record<BotSide, BotTools> => {
  const tools = (side: BotSide): BotTools => ({
    sample: null,
    viewer: { userId, role: "owner", side },
    store,
    openDb: () => Promise.resolve(hasDatabase ? test.db : null),
    commit: null,
    now: () => NOW,
    newId: () => "id",
  })
  return { paper: tools("paper"), real: tools("real") }
}

const blobStore = (): DocumentStore => ({ ...memoryStore(), kind: "blob" })

const STATUS: BotStatus = {
  ...{ runId: "r", heartbeatTs: NOW, revision: 0, mode: "paper" },
  ...{ state: "running", stopReason: null, note: "", limits: DEFAULT_LIMITS },
  ...{ cash: 90_000_000, atRisk: 0, pnlToday: 0, pnlTotal: 0, feesTotal: 0 },
  ...{ drawdown: 0, openOrders: [], positions: [], armedUntil: 0 },
  ...{ rule: null, signals: NO_SIGNALS, problem: null },
  shift: {
    ...{ holder: "shift-1", startedTs: NOW - HOUR },
    ...{ endsTs: null, leaseUntil: NOW + HOUR },
  },
}

const runOf = (
  id: string,
  mode: "paper" | "live",
  tickers: string[],
  ts: number
) => ({
  run: {
    ...{ id, mode, plan: planFor(RULE), limits: DEFAULT_LIMITS },
    ...{ limitChanges: [], startedTs: ts, updatedTs: NOW, endedTs: null },
    ...{ stopReason: null, pnl: 0, fees: 0 },
  },
  orders: [],
  fills: tickers.map((ticker, n) =>
    fill({ id: `${id}-${n}`, ticker, ts: ts + n * 60_000 })
  ),
  equity: [],
})

const on = (contracts: readonly ContractTrading[], series: string) => {
  const found = contracts.find(({ facts }) => facts.series === series)
  if (!found) throw new Error(`No ${series}.`)
  return found
}

describe("what the bots trade", () => {
  it("joins plans, fills and tests for each contract type, and adds up", async () => {
    const who = { userId: "trading", role: "owner" } as const
    const store = blobStore()
    const tools = toolsFor("trading", store)
    const paper = [
      ...Array.from({ length: 6 }, (_, n) => `KXBTC15M-T-${n}`),
      ...Array.from({ length: 2 }, (_, n) => `KXEURUSD-T-${n}`),
    ]
    await saveBotHistory(
      test.db,
      who,
      runOf("trading-today", "paper", paper, NOW - 2 * HOUR)
    )
    await saveBotHistory(
      test.db,
      who,
      runOf("trading-old", "live", ["KXBTC15M-OLD-1"], NOW - 9 * DAY)
    )
    await test.db.insert(outcomes).values(
      [...paper, "KXBTC15M-OLD-1"].map((ticker, n) => ({
        ...outcome({ ticker, result: n % 2 === 0 ? "yes" : "no" }),
        recordedTs: NOW,
      }))
    )
    await saveStrategies(store, who, "KXBTC15M", {
      through: NOW,
      versions: [
        {
          hash: HASH,
          from: NOW - 10 * DAY,
          days: sampleDays(NOW, 10, 20, 7_000, () => 15),
        },
      ],
    })
    await assignRule(store, tools.paper.viewer, NOW, RULE)
    await writeBotStatus(store, tools.paper.viewer, {
      ...STATUS,
      strategy: HASH,
      positions: [
        {
          ...{ ticker: "KXBTC15M-NEXT-1", qty: 100, cost: 500_000 },
          ...{ realized: 0, fees: 0 },
        },
      ],
    })

    const { bots, contracts, problems } = await readTrading(tools)
    expect(problems).toEqual([])
    expect(bots.paper).toMatchObject({ word: "Running", isTrading: true })
    expect(bots.paper.account.total).toBe(90_500_000)
    expect(bots.real).toMatchObject({ word: "No bot yet", isTrading: false })

    const bitcoin = on(contracts, "KXBTC15M")
    expect(bitcoin.sides.paper).toMatchObject({ duty: "running", open: 1 })
    expect(bitcoin.sides.paper.returns.today).toMatchObject({
      trades: 6,
      wins: 3,
    })
    // Real money traded nine days ago, so it is in the 30 days and not in the seven.
    expect(bitcoin.sides.real.returns.week.trades).toBe(0)
    expect(bitcoin.sides.real.returns.month.trades).toBe(1)
    const [line] = bitcoin.lines.filter(({ side }) => side === "paper")
    expect(line).toMatchObject({
      hash: HASH,
      ref: "version:learned-odds@12",
      duty: "running",
      live: { trades: 6 },
      test: { kind: "followed", stats: { trades: 200 } },
      comparison: { kind: "too_few", side: "live", trades: 6, days: 1 },
    })
    // A contract type that no plan names any more still counts, under its own class.
    const other = on(contracts, "KXEURUSD")
    expect(other.lines).toMatchObject([
      { duty: "past", test: null, comparison: { kind: "no_test" } },
    ])
    expect(other.sides.paper.duty).toBe("past")
    // The parts of a bot make the whole.
    for (const side of ["paper", "real"] as const)
      expect(
        contracts.reduce(
          (sum, { sides }) => sum + sides[side].returns.all.pnl,
          0
        )
      ).toBe(bots[side].returns.all.pnl)
    expect(bots.paper.profit.at(-1)?.pnl).toBe(bots.paper.returns.all.pnl)
    expect(
      activeContracts(contracts).map(({ facts }) => facts.series)
    ).toContain("KXBTC15M")
    expect(activeContracts(contracts)).not.toContain(other)
  })

  it("has the newest trades of both bots on the page of a contract type", async () => {
    const tools = toolsFor("trading", blobStore())
    const found = await readContract(tools, factsNamed("KXBTC15M"))
    expect(found?.trades).toHaveLength(7)
    expect(found?.trades[0]).toMatchObject({
      side: "paper",
      ticker: "KXBTC15M-T-5",
      bought: "yes",
    })
    expect(found?.trades.at(-1)).toMatchObject({ side: "real" })
  })

  it("shows every contract type of the list before anything was traded", async () => {
    const { bots, contracts } = await readTrading(
      toolsFor("nobody", blobStore(), false)
    )
    expect(contracts.map(({ facts }) => facts.series)).toEqual(
      SERIES_FACTS.map(({ series }) => series)
    )
    expect(bots.paper.returns.all.share).toBeNull()
    expect(bots.paper.profit).toEqual([])
  })
})

const factsNamed = (series: string) => {
  const facts = SERIES_FACTS.find((one) => one.series === series)
  if (!facts) throw new Error(`No ${series}.`)
  return facts
}

describe("the address of a contract type", () => {
  it("is one of its own for every type of the list, and leads back to it", () => {
    const ids = SERIES_FACTS.map(contractId)
    expect(new Set(ids).size).toBe(ids.length)
    for (const facts of SERIES_FACTS) {
      expect(contractId(facts)).toMatch(/^[a-z0-9-]+$/)
      expect(contractWith(contractId(facts))).toBe(facts)
    }
  })

  it("finds a type that is in no list by its ticker, once a bot traded it", () => {
    expect(contractWith("kxmade")).toBeNull()
    const facts = contractWith("kxmade", ["KXMADE"])
    expect(facts?.series).toBe("KXMADE")
    expect(facts && contractPath(facts)).toBe("/markets/kxmade")
    expect(facts && contractName(facts)).toBe("KXMADE")
  })

  it("is named by what it is about", () => {
    expect(contractName(factsNamed("KXBTC15M"))).toBe(
      "Bitcoin, 15-minute up or down"
    )
  })
})
