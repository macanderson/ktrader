/**
 * What the bot saves for studies of how orders fill. The capture ledger reads the looks of rules
 * without turns from it (`capture/looks.ts`), and nothing decides by it: one line of JSON
 * for each `StudyLine`, in `bot/<owner>/study/<day>/<time>.jsonl` (`packages/db/src/bot-study-log.ts`).
 *
 * Whose clock a time is on, everywhere in this file:
 * - bot: the bot's own clock, which is corrected to Kalshi's (`apps/bot/src/clock.ts`).
 * - Kalshi: what Kalshi wrote into its message.
 * All of them are epoch milliseconds. Prices are YES prices in 1/10,000 dollar, and a `Qty` is
 * 1/100 contract. What was not known is null or left out, and never zero.
 */
import type { LiveView } from "../live/engine"
import type { MarketView } from "../engine"
import type { Book, Quote } from "../market"
import type { BookSide, OrderRequest, OrderStatus, RunMode } from "../orders"
import type { Rule } from "../rule"
import type { PaperPicture, PaperStep } from "../sim/paper-exchange"
import type { TurnReading } from "../sim/turn-reading"
import type { Price, Qty } from "../units"
import type { TurnOutcome } from "./turn-counts"

export type StudyLine = TurnNote | OrderNote | LostNote

/** Lines that were dropped before this one, because the store did not answer for too long. */
export interface LostNote {
  kind: "lost"
  /** Bot. */
  ts: number
  lines: number
}

/* Turns */

/** One decision of a rule about one market: what it decided, and what it went by. */
export interface TurnNote {
  kind: "turn"
  /** Bot: when the look began. */
  ts: number
  runId: string
  /** The strategy, in a run with several. */
  leg: string | null
  ticker: string
  /**
   * What the capture ledger counts the turn as. Null for a sample: a rule without turns
   * decides at every look, several times a second, and one look a minute is kept of it.
   */
  outcome: TurnOutcome | null
  /** The reason in words, as the Bot page shows it. For a sample what kept the bot from deciding, or null. */
  words: string | null
  /** The decision: side, size, limit, needed edge, and odds, price and edge of both sides. `reading.turn` is the moment it is about, and `reading.why` the rule's reason. */
  reading: TurnReading
  input: TurnInput
}

/** What the bot saw when it decided. For a turn that nobody decided too: then it says what was there. */
export interface TurnInput {
  bid: Price | null
  bidQty: Qty
  ask: Price | null
  askQty: Qty
  /** How old these prices were, in milliseconds. Null while none is known. */
  quoteAgeMs: number | null
  /** Odds of YES, 0 to 1. */
  model: number | null
  blended: number | null
  /** The odds of YES by the model that sets the stake. Left out without one. */
  stakeOdds?: { modelVersion: string; odds: number }
  /** Kalshi: of which night the learned numbers in the odds are. Left out without them. */
  nightTs?: number
  /** The coin's price in dollars, and the second that it describes. */
  index: number | null
  indexTs: number | null
  /** How late that price came in, in milliseconds. */
  indexDelayMs: number | null
  /** The newest whole minute that the odds have. */
  minuteTs: number | null
  floorStrike: number | null
  capStrike: number | null
  /** How far the window before moved, in standard deviations. */
  lastWindowSd: number | null
  newsWindow: boolean
  /** What the rule compares with now, when it goes by a move: the middle price, the coin's price, or the dollars of big orders over so many seconds. */
  past?: { seconds: number; value: number | null }
  /** What the strategy held: YES above zero, NO below. */
  heldQty: Qty
  /** Its orders that were not over. */
  openOrders: number
  /** How often it had bought in this market. */
  entries: number
}

export function turnInput(
  { entry }: Rule,
  view: MarketView & Partial<Pick<LiveView, "nightTs">>,
  entries: number
): TurnInput {
  const { spec, past, quoteAgeMs, position, orders } = view
  const { nightTs } = view
  const compared =
    entry.kind === "price_move"
      ? { seconds: entry.seconds, value: past.mid(entry.seconds) }
      : entry.kind === "bitcoin_move"
        ? { seconds: entry.seconds, value: past.index(entry.seconds) }
        : entry.kind === "big_orders"
          ? { seconds: entry.seconds, value: past.bigNet(entry.seconds) }
          : null
  return {
    ...{ bid: view.bid, bidQty: view.bidQty },
    ...{ ask: view.ask, askQty: view.askQty },
    quoteAgeMs: Number.isFinite(quoteAgeMs) ? quoteAgeMs : null,
    ...{ model: view.model, blended: view.blended },
    ...(nightTs != null && { nightTs }),
    ...(view.stakeOdds && { stakeOdds: view.stakeOdds }),
    index: past.index(0),
    indexTs: view.indexTs ?? null,
    indexDelayMs: view.indexDelayMs ?? null,
    minuteTs: view.minuteTs ?? null,
    ...{ floorStrike: spec.floorStrike, capStrike: spec.capStrike },
    ...{ lastWindowSd: view.lastWindowSd, newsWindow: view.newsWindow },
    ...(compared && { past: compared }),
    ...{ heldQty: position.qty, openOrders: orders.length, entries },
  }
}

/* Orders */

/** One order that left, real or on paper, once it is over. */
export interface OrderNote extends Pick<
  OrderRequest,
  | "clientId"
  | "ticker"
  | "price"
  | "qty"
  | "tif"
  | "postOnly"
  | "reduceOnly"
  | "expiresTs"
> {
  kind: "order"
  /** Bot: when it was handed to the place to trade. */
  ts: number
  runId: string | null
  mode: RunMode
  /** The exchange's id. On paper the bot's own. */
  orderId: string | null
  /** `bid` buys YES, `ask` sells it or buys NO. */
  book: BookSide
  /** As it was last. An order that is not over was still out when the process ended. */
  status: OrderStatus
  filledQty: Qty
  error: string | null
  /** Bot: when the bot heard that it was over. Null while it was not. */
  overTs: number | null
  /** See `OrderTimesNote`. Null when nothing is known of them. */
  times: OrderTimesNote | null
  /** What the bot's own book showed right before the order was sent. Null when it had none. */
  before: BookAtPrice | null
  /** Bot: when the bot first heard that the order waits in the book. Null for one that never did. */
  acceptedTs: number | null
  /** The first book that came in after that. It can have the order itself in it. Null when none came until the note ended. */
  accepted: BookAtPrice | null
  /** The exchange's word on the place in the line, oldest first. Only of an order that waited at a real or a practice exchange. */
  queue?: QueueReading[]
  /** How the order was played on paper. There is no time of an exchange in it, because none ever heard of the order. */
  paper?: PaperNote
}

/** The moments of `OrderMoments` in `apps/bot/src/order-times.ts`, all of them bot but the last. */
export interface OrderTimesNote {
  indexTs: number | null
  indexHeardTs: number | null
  priceTs: number | null
  lookTs?: number
  /** The decision was made. */
  decidedTs: number | null
  savedTs: number | null
  /** It was sent. On paper: when it would have been. */
  sentTs: number
  /** On paper the pretend exchange's answer, `PaperNote.delayMs` later at the earliest. */
  answeredTs: number | null
  /** Kalshi: when it took the order in. Always left out on paper. */
  exchangeTs?: number
}

/** The bot's own book at the price of an order, on the side where the order waits. */
export interface BookAtPrice {
  /** Bot: when it came in. */
  heardTs: number
  /** Kalshi: of the newest change in it. */
  ts: number
  /** `Book.seq`. Null where nobody knows it, as with `quotes`. */
  seq: number | null
  /** `quotes`: this market came without a book, only with its best prices. */
  from: "book" | "quotes"
  /** Waiting at the order's price. Zero is known to be nobody. Null where only the best prices are known and this is none of them. */
  qty: Qty | null
  bid: Price | null
  bidQty: Qty
  ask: Price | null
  askQty: Qty
}

/** One question about the place in the line, whether it was answered or not. Order, market, side and price are those of its `OrderNote`. */
export interface QueueReading {
  /** `end`: asked once the order was over. Kalshi then says how many wait ahead of where it was. */
  phase: "first" | "waiting" | "end"
  /** Bot. Null when nobody asked: `error` says why. */
  askedTs: number | null
  /** Bot. Null when no answer came. */
  answeredTs: number | null
  /** As Kalshi wrote it, such as "12.00". Null when the reading is missing. */
  position: string | null
  /** Contracts of others that trade before the order, at its own price. Better prices are not in it. */
  unit: "contracts"
  error: string | null
  /** What was left of the order when it was asked, as far as the bot knew. */
  remainingQty: Qty
  /** The bot's own book when the answer came. */
  book: BookAtPrice | null
}

/** All times in it are bot, but those of a `PaperPicture` and of a trade, which are Kalshi. */
export interface PaperNote {
  /** When the order reached the pretend exchange. Before it did: when it would. */
  arrivesTs: number
  /** What that time assumes from sending to arriving, and where the number stands. */
  delayMs: number
  delayFrom: string
  /** The newest prices when it arrived. Null when it never did, or when there were none. */
  arrival: PaperPicture | null
  /** How many contracts of others waited ahead, each time that changed. `ahead` is null while nobody can say. */
  queue: PaperQueueStep[]
  /** Changes after the last one in `queue`, which are not written down one by one. */
  queueLeftOut: number
  fills: PaperFillStep[]
}

type StepOf<K extends PaperStep["kind"]> = Omit<
  Extract<PaperStep, { kind: K }>,
  "kind" | "clientId"
>
export type PaperQueueStep = StepOf<"queue">
export type PaperFillStep = StepOf<"fill">

/** What a book says of the price of an order. */
export function bookAtPrice(
  seen: { heardTs: number; book: Book } | { heardTs: number; quote: Quote },
  book: BookSide,
  price: Price
): BookAtPrice {
  const { heardTs } = seen
  if ("quote" in seen) {
    const { ts, bid, bidQty, ask, askQty } = seen.quote
    const [best, bestQty] = book === "bid" ? [bid, bidQty] : [ask, askQty]
    const isBetter =
      best === null || (book === "bid" ? price > best : price < best)
    return {
      ...{ heardTs, ts, seq: null, from: "quotes" },
      qty: best === price ? bestQty : isBetter ? 0 : null,
      ...{ bid, bidQty, ask, askQty },
    }
  }
  const { ts, seq = null, bids, asks, rest } = seen.book
  const levels = book === "bid" ? bids : asks
  const level = levels.find((one) => one.price === price)
  const last = levels.at(-1)
  // A book that was cut says nothing of the prices behind its last one.
  const isBeyond =
    rest !== undefined &&
    last !== undefined &&
    (book === "bid" ? price < last.price : price > last.price)
  return {
    ...{ heardTs, ts, seq, from: "book" },
    qty: level?.qty ?? (isBeyond ? null : 0),
    ...{ bid: bids[0]?.price ?? null, bidQty: bids[0]?.qty ?? 0 },
    ...{ ask: asks[0]?.price ?? null, askQty: asks[0]?.qty ?? 0 },
  }
}
