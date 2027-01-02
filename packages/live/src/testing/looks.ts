/** A bot's signal log in which each line looked at an order book, for what `../book-offers.ts` measures. */
import { type BotStatus, DEFAULT_LIMITS, type SignalLine } from "@ktrader/core"
import {
  appendSignals,
  type BotOwner,
  chainSignal,
  type DocumentStore,
  NO_SIGNALS,
  readBotStatus,
  writeBotStatus,
} from "@ktrader/db"

/** Every look that a test writes ends before the weeks that are sealed for agents (`../jobs/seal.ts`). */
const START = Date.parse("2026-11-20T00:00:00Z")
const QUARTER_HOUR = 900_000

type Look = Extract<SignalLine, { kind: "signal" }>

/** A signal to buy `side` in the `n`th quarter of an hour, where that side had `offered` hundredths. */
export const lookAt = (
  runId: string,
  n: number,
  offered: number,
  changes: Partial<Look> = {}
): Look => {
  const ts = START + n * QUARTER_HOUR
  const side = changes.side ?? "yes"
  return {
    kind: "signal",
    ts,
    runId,
    ticker: `KXBTC15M-${n}`,
    closeTs: ts + QUARTER_HOUR,
    side,
    reason: "above 80",
    quote: {
      ts,
      bid: 8000,
      ask: 8100,
      bidQty: side === "no" ? offered : 9_999_900,
      askQty: side === "yes" ? offered : 9_999_900,
    },
    book: null,
    model: null,
    blended: null,
    index: null,
    order: null,
    refused: "It is a test.",
    ...changes,
  }
}

const STATUS: BotStatus = {
  runId: "run-1",
  heartbeatTs: START,
  revision: 1,
  mode: "paper",
  state: "running",
  stopReason: null,
  note: "Waiting for a better price.",
  limits: DEFAULT_LIMITS,
  cash: 0,
  atRisk: 0,
  pnlToday: 0,
  pnlTotal: 0,
  feesTotal: 0,
  drawdown: 0,
  openOrders: [],
  positions: [],
  armedUntil: null,
  rule: null,
  shift: {
    holder: "shift-1",
    startedTs: START,
    endsTs: null,
    leaseUntil: START,
  },
  signals: NO_SIGNALS,
  problem: null,
}

/** Writes lines at the end of a bot's log, and the status that says where it ends. */
export async function writeLines(
  store: DocumentStore,
  owner: BotOwner,
  lines: readonly SignalLine[]
): Promise<void> {
  const status = await readBotStatus(store, owner)
  let head = status?.signals ?? NO_SIGNALS
  const entries = lines.map((line) => {
    const entry = chainSignal(head, line)
    head = { seq: entry.seq, hash: entry.hash }
    return entry
  })
  await appendSignals(store, owner, entries)
  await writeBotStatus(store, owner, { ...STATUS, signals: head })
}

/** `count` looks, a quarter of an hour apart, each at a book that offers `offered` hundredths. */
export const writeLooks = (
  store: DocumentStore,
  owner: BotOwner,
  runId: string,
  count: number,
  offered: number
): Promise<void> =>
  writeLines(
    store,
    owner,
    Array.from({ length: count }, (_, n) => lookAt(runId, n, offered))
  )
