/** A made-up signal log of a bot, for the tests of the signs that read it. */
import type { Side, SignalLine } from "@ktrader/core"
import type { ListedBot } from "@ktrader/core/bots/list"
import type { DocumentStore, Viewer } from "@ktrader/db"
import {
  appendSignals,
  chainSignal,
  NO_SIGNALS,
  ownerOfBot,
  readSignals,
} from "@ktrader/db"
import { formatMarket } from "@ktrader/kalshi/tickers"

const MINUTE = 60_000
const QUARTER = 15 * MINUTE

/** Who the web app takes everybody for: `getViewer`. */
export const OWNER: Viewer = { userId: "owner", role: "owner" }
/** The first round that counts closes a quarter of an hour after `FIRST_ROUND_TS`. */
export const closeAt = (n: number): number =>
  Date.UTC(2026, 11, 31) + n * QUARTER

/** The ticker of a 15-minute window. The series need not be one that we know. */
export const windowTicker = (series: string, closeTs: number): string =>
  `${series}-${new Date(closeTs).toISOString().slice(0, 16)}`
/** The ticker of one level of Bitcoin's hourly ladder. */
export const levelTicker = (closeTs: number, floor: number): string =>
  formatMarket({ series: "KXBTCD", closeTs, strike: { kind: "above", floor } })

export interface Wanted {
  ticker: string
  closeTs: number
  runId?: string
  leg?: string
  side?: Side
  /** The learned odds and the model's own, of YES. */
  blended?: number | null
  model?: number | null
  bid?: number | null
  ask?: number | null
  /** What a contract cost, as a YES price. Null when nothing was bought. */
  paid?: number | null
  /** False while the order is out. */
  isOver?: boolean
  /** The limits refused the order. */
  isRefused?: boolean
}

type Signal = Extract<SignalLine, { kind: "signal" }>

/** The lines of one signal, with what its order bought. `seq` is the number of the first of them. */
function linesOf(
  seq: number,
  {
    ticker,
    closeTs,
    runId = "run-1",
    leg,
    side = "yes",
    blended = 0.74,
    model = 0.8,
    bid = 6_900,
    ask = 7_100,
    paid = 7_100,
    isOver = true,
    isRefused = false,
  }: Wanted
): SignalLine[] {
  const ts = closeTs - 5 * MINUTE
  const clientId = `${runId}-${seq}`
  const signal: Signal = {
    kind: "signal",
    ts,
    runId,
    ...(leg === undefined ? {} : { leg }),
    ticker,
    closeTs,
    side,
    reason: "Test",
    quote: { ts, bid, bidQty: 1_000, ask, askQty: 1_000 },
    book: null,
    model,
    blended,
    index: null,
    order: isRefused
      ? null
      : {
          clientId,
          book: side === "yes" ? "bid" : "ask",
          price: 7_200,
          qty: 100,
          expiresTs: null,
        },
    refused: isRefused ? "Too large" : null,
  }
  if (isRefused) return [signal]
  const filledQty = paid === null ? 0 : 100
  const fill: SignalLine[] =
    paid === null
      ? []
      : [
          {
            kind: "fill",
            ts: ts + 100,
            signal: seq,
            clientId,
            price: paid,
            qty: filledQty,
            fee: 15_000,
            maker: false,
            fillTs: ts + 90,
          },
        ]
  const over: SignalLine[] = isOver
    ? [
        {
          kind: "order",
          ts: ts + 200,
          signal: seq,
          clientId,
          status: "filled",
          filledQty,
          error: null,
        },
      ]
    : []
  return [signal, ...fill, ...over]
}

/** Adds these lines at the end of the bot's log: a run that begins or ends. */
export async function addLines(
  store: DocumentStore,
  lines: readonly SignalLine[],
  bot: Pick<ListedBot, "id" | "side"> = { id: "paper", side: "paper" }
): Promise<void> {
  const owner = ownerOfBot(OWNER, bot)
  let head = (await readSignals(store, owner)).at(-1) ?? NO_SIGNALS
  const added = []
  for (const line of lines) {
    const entry = chainSignal({ seq: head.seq, hash: head.hash }, line)
    added.push(entry)
    head = entry
  }
  await appendSignals(store, owner, added)
}

/** Adds these signals at the end of the bot's log, as the bot writes them. */
export async function addSignals(
  store: DocumentStore,
  wanted: readonly Wanted[],
  bot: Pick<ListedBot, "id" | "side"> = { id: "paper", side: "paper" }
): Promise<void> {
  const owner = ownerOfBot(OWNER, bot)
  let head = (await readSignals(store, owner)).at(-1) ?? NO_SIGNALS
  const added = []
  for (const one of wanted)
    for (const line of linesOf(head.seq + 1, one)) {
      const entry = chainSignal({ seq: head.seq, hash: head.hash }, line)
      added.push(entry)
      head = entry
    }
  await appendSignals(store, owner, added)
}
