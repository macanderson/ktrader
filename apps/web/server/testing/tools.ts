/** `Tools` for a test: storage in this process, a clock that only a wait moves, made-up prices. */
import {
  type BotStatus,
  DEFAULT_LIMITS,
  defaultPlan,
  REAL_LIMITS,
  ruleChecksum,
} from "@ktrader/core"
import {
  type DocumentStore,
  memoryStore,
  NO_SIGNALS,
  type Viewer,
} from "@ktrader/db"

import { onList } from "../../app/api/bot/tools"
import type { Tools } from "../capabilities/tools"

export const NOW = Date.UTC(2026, 11, 28, 19, 22, 30)
export const OWNER: Viewer = { userId: "owner", role: "owner" }
const MINUTE = 60_000

export interface TestTools extends Tools {
  clock: { now: number }
  /** What goes on after an answer. A test waits for it with `Promise.all`. */
  goingOn: Promise<unknown>[]
}

/** @param openDb The database of the test. There is none when it is left out. */
export function testTools(
  viewer: Viewer = OWNER,
  openDb: Tools["openDb"] = () => Promise.resolve(null)
): TestTools {
  const clock = { now: NOW }
  const goingOn: Promise<unknown>[] = []
  let ids = 0
  const newId = (): string => `id-${++ids}`
  const store: DocumentStore = { ...memoryStore(), kind: "blob" }
  const now = (): number => clock.now
  const bot: Tools["bot"] = (side) =>
    Promise.resolve({
      sample: null,
      viewer: { ...viewer, side },
      caller: "agent",
      store,
      openDb,
      commit: "a".repeat(40),
      now,
      newId,
    })
  return {
    clock,
    goingOn,
    store,
    openDb,
    signals: () => Promise.resolve({ store, openDb }),
    now,
    newId,
    env: {},
    bot,
    listedBot: (id) => onList(id, bot),
    backtest: { store, database: openDb, viewer, caller: "agent", now, newId },
    rest: {
      event: () =>
        Promise.resolve({ ticker: "E", title: "Bitcoin", markets: [] }),
      markets: () => Promise.resolve([]),
      books: () => Promise.resolve(new Map()),
      trades: () => Promise.resolve([]),
      candles: () => Promise.resolve(new Map()),
    } as unknown as Tools["rest"],
    // A price that goes up a dollar each minute.
    history: (ts) =>
      Promise.resolve({
        closes: Array.from({ length: 1_560 }, (_, index) => ({
          ts: Math.floor(ts / MINUTE) * MINUTE - (1_559 - index) * MINUTE,
          close: 90_000 + index,
        })),
        statuses: [],
      }),
    coinPrices: (coins) =>
      Promise.resolve(new Map(coins.map((coin) => [coin, 90_000]))),
    arxiv: () => Promise.reject(new Error("A test reached for the network.")),
    askProvider: () =>
      Promise.reject(new Error("A test reached for the network.")),
    wait: (ms) => {
      clock.now += ms
      return Promise.resolve()
    },
    checks: {
      jobs: () => Promise.resolve(Response.json({ ok: true })),
      recorder: () => Promise.resolve(Response.json({ ok: true })),
      kalshi: () => Promise.resolve(Response.json({ ok: true })),
    },
    startJob: () => Promise.resolve({ ok: true, value: "Ran the job." }),
    coding: null,
    issues: null,
    studies: null,
    users: null,
    waitUntil: (work) => void goingOn.push(work),
    cutOffTs: () => clock.now + 800_000,
  }
}

/** A bot that is there and waits for its start. */
export const botStatus = (mode: BotStatus["mode"]) => ({
  runId: null,
  heartbeatTs: NOW - 3_000,
  revision: 0,
  mode,
  state: "off" as const,
  stopReason: null,
  note: "Waiting.",
  limits: mode === "live" ? REAL_LIMITS : DEFAULT_LIMITS,
  cash: 100_000_000,
  atRisk: 0,
  pnlToday: 0,
  pnlTotal: 0,
  feesTotal: 0,
  drawdown: 0,
  openOrders: [],
  positions: [],
  armedUntil: 0,
  rule: { checksum: ruleChecksum(defaultPlan().rule), counted: false },
  shift: {
    holder: "shift-1",
    startedTs: NOW - 720_000,
    endsTs: null,
    leaseUntil: NOW + 87_000,
  },
  signals: NO_SIGNALS,
  problem: null,
  money: null,
  openEnds: true,
})
