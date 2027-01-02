/**
 * Writes down what studies of fills need to know of every order that leaves, real and on paper:
 * `OrderNote` in `packages/core/src/records/study-log.ts` says what each field is.
 *
 * While a real order waits, Kalshi is asked for its place in the line: as soon as the order is
 * known to wait, then every `READ_EVERY_MS`, and once more when it is over. A bid waits for
 * about 5 seconds, so that gives about ten readings.
 *
 * None of this is in the way of an order, a cancel or the take that follows a bid:
 * - Nothing that trades waits for anything here, and whatever fails here stays here.
 * - One question for an order is out at a time. `queuePositionOf` of the gateway reads from
 *   another address than orders go to, out of another budget, and asks nothing while less than
 *   half of that budget is left.
 * - The last question waits `END_AFTER_MS`, so the take that follows a bid is gone by then.
 */
import type {
  Book,
  LiveEvent,
  Order,
  OrderGateway,
  OrderRequest,
  QueueAnswer,
  Quote,
} from "@ktrader/core"
import { bookAtPrice } from "@ktrader/core/records/study-log"
import type {
  BookAtPrice,
  OrderNote,
  PaperNote,
  QueueReading,
} from "@ktrader/core/records/study-log"
import { isOver } from "@ktrader/core/risk/order-machine"
import type { PaperStep } from "@ktrader/core/sim/paper-exchange"
import type { Clock } from "@ktrader/live/clock"

import type { OrderMoments } from "./order-times"
import { PAPER_DELAY_FROM } from "./paper-gateway"
import { quietly } from "./study-log"

export const READ_EVERY_MS = 500
/** An order that waits for longer than a bid of a turn is asked about less often. */
const OFTEN = 20
const READ_SELDOM_MS = 10_000
/** After a question that the rate limit stood in the way of. */
const STAY_AWAY_MS = 2_000
/** Readings of one order at most, its end not counted. */
const MOST_READINGS = 200
/** From the end of an order to the last question, and to the end of its note. */
export const END_AFTER_MS = 250
/** The gateway gives up before this. It is for one that never answers. */
export const NO_ANSWER_MS = 3_000
/** Moves in the line of a paper order that are written down one by one. */
const MOST_MOVES = 200
/** Orders that are followed at a time. The oldest one is saved as it is when there are more. */
const MOST_ORDERS = 500

type Seen = { heardTs: number; book: Book } | { heardTs: number; quote: Quote }

interface Followed {
  /** The bot, by its id on the list. */
  botId: string
  request: OrderRequest
  gateway: NotedGateway
  keep: (note: OrderNote) => void
  sentTs: number
  order: Order | null
  before: BookAtPrice | null
  acceptedTs: number | null
  accepted: BookAtPrice | null
  overTs: number | null
  queue: QueueReading[]
  paper: PaperNote | null
  /** A question is out. */
  isAsking: boolean
  /** `END_AFTER_MS` have passed since it was over: now the last question may go. */
  isEndDue: boolean
  /** Stops the timer of the next question. */
  stopWaiting: () => void
}

type NotedGateway = Pick<
  OrderGateway,
  "mode" | "place" | "onOrder" | "reachOf" | "queuePositionOf"
>

export interface OrderNotesOptions {
  clock: Clock
  /** `OrderTimes.momentsOf`. */
  momentsOf: (clientId: string) => OrderMoments | null
}

export class OrderNotes {
  /** By market: the newest book, or the best prices where there is none. */
  private readonly seen = new Map<string, Seen>()
  /** By our own id, until the note is complete. */
  private readonly followed = new Map<string, Followed>()
  private readonly closes = new Map<string, number>()

  constructor(private readonly options: OrderNotesOptions) {}

  hear(event: LiveEvent, now: number): void {
    quietly(() => this.look(event, now))
  }

  private look(event: LiveEvent, now: number): void {
    switch (event.type) {
      case "hello":
        // What was seen before it is out of date. The markets and their books come again.
        this.seen.clear()
        return
      case "markets":
        for (const { ticker, closeTs } of event.markets)
          this.closes.set(ticker, closeTs)
        for (const [ticker, closeTs] of this.closes)
          if (closeTs < now - 60_000) {
            this.closes.delete(ticker)
            this.seen.delete(ticker)
          }
        return
      case "book":
        this.see(event.book.ticker, { heardTs: now, book: event.book })
        return
      case "quotes":
        for (const quote of event.quotes) {
          const last = this.seen.get(quote.ticker)
          if (!last || "quote" in last)
            this.see(quote.ticker, { heardTs: now, quote })
        }
        return
      case "bye":
      case "health":
      case "index":
      case "prints":
        return
    }
  }

  private see(ticker: string, seen: Seen): void {
    this.seen.set(ticker, seen)
    for (const one of this.followed.values())
      if (
        one.acceptedTs !== null &&
        one.accepted === null &&
        one.request.ticker === ticker
      )
        one.accepted = this.bookOf(one.request)
  }

  private bookOf({ ticker, book, price }: OrderRequest): BookAtPrice | null {
    const seen = this.seen.get(ticker)
    return seen ? bookAtPrice(seen, book, price) : null
  }

  /**
   * Notes every order that goes through this gateway from now on, and gives each note to `keep`
   * once the order is over. For after `OrderTimes.follow`.
   */
  follow(
    botId: string,
    gateway: NotedGateway,
    keep: (note: OrderNote) => void
  ): void {
    const place = gateway.place.bind(gateway)
    gateway.place = (request) => {
      // Before it goes: this only looks up a book that is in memory.
      quietly(() => this.begin({ botId, request, gateway, keep }))
      const answer = place(request)
      answer.then(
        (order) => quietly(() => this.hearOf(order)),
        () => undefined
      )
      return answer
    }
    gateway.onOrder((order) => quietly(() => this.hearOf(order)))
  }

  /** What the pretend exchange did with an order of a paper gateway. */
  hearPaper(step: PaperStep): void {
    quietly(() => {
      const { paper } = this.followed.get(step.clientId) ?? {}
      if (step.kind === "sent") this.beginPaper(step)
      else if (paper) addStep(paper, step)
    })
  }

  private beginPaper(step: Extract<PaperStep, { kind: "sent" }>): void {
    const one = this.followed.get(step.clientId)
    if (one)
      one.paper = {
        ...{ arrivesTs: step.arrivesTs, delayMs: step.delayMs },
        ...{ delayFrom: PAPER_DELAY_FROM, arrival: null },
        ...{ queue: [], queueLeftOut: 0, fills: [] },
      }
  }

  /** Gives away the notes of a bot as they are, or of all of them. For its end: nobody hears any more what becomes of its orders. */
  close(botId?: string): void {
    for (const one of [...this.followed.values()])
      if (botId === undefined || one.botId === botId) this.end(one)
  }

  private begin(
    about: Pick<Followed, "botId" | "request" | "gateway" | "keep">
  ): void {
    const { request } = about
    const { clientId } = request
    // An id that was used before sends nothing.
    if (this.followed.has(clientId)) return
    this.followed.set(clientId, {
      ...about,
      sentTs: this.options.clock.now(),
      order: null,
      before: this.bookOf(request),
      ...{ acceptedTs: null, accepted: null, overTs: null },
      ...{ queue: [], paper: null },
      ...{ isAsking: false, isEndDue: false, stopWaiting: () => undefined },
    })
    const [oldest] = this.followed.values()
    if (this.followed.size > MOST_ORDERS && oldest) this.end(oldest)
  }

  /** The gateway's stream and the answer to the order both say how it is, in any order. */
  private hearOf(order: Order): void {
    const one = this.followed.get(order.clientId)
    if (!one || one.overTs !== null) return
    one.order = order
    if (order.status === "resting" && one.acceptedTs === null) {
      one.acceptedTs = this.options.clock.now()
      this.askIn(one, 0)
    }
    if (!isOver(order)) return
    one.overTs = this.options.clock.now()
    one.stopWaiting()
    this.options.clock.after(END_AFTER_MS, () => {
      one.isEndDue = true
      // While a question is out, its answer goes on from here.
      if (!one.isAsking) this.askLast(one)
    })
  }

  private askIn(one: Followed, ms: number): void {
    if (!asksExchange(one)) return
    one.stopWaiting = this.options.clock.after(ms, () => {
      const phase = one.queue.length === 0 ? "first" : "waiting"
      this.ask(one, phase, (limited, triedTs) => {
        // Its note was given away while the question was out.
        if (this.followed.get(one.request.clientId) !== one) return
        if (one.overTs !== null) {
          if (one.isEndDue) this.askLast(one)
        } else if (one.queue.length < MOST_READINGS) {
          const everyMs =
            one.queue.length < OFTEN ? READ_EVERY_MS : READ_SELDOM_MS
          const leftMs = triedTs + everyMs - this.options.clock.now()
          this.askIn(one, Math.max(limited ? STAY_AWAY_MS : 0, leftMs))
        }
      })
    })
  }

  /** The order is over. One that waited is asked about once more, and then its note is complete. */
  private askLast(one: Followed): void {
    const { request, order } = one
    // `close` gave its note away meanwhile.
    if (this.followed.get(request.clientId) !== one) return
    // An order that took all it wanted was never in a line, and one that was turned down never got there.
    if (
      !asksExchange(one) ||
      (one.acceptedTs === null && !request.postOnly) ||
      order?.orderId == null ||
      order.status === "rejected"
    )
      return this.end(one)
    if (one.queue.length === 0)
      one.queue.push(
        missing(one, "first", "The order was over before the first question.")
      )
    this.ask(one, "end", () => this.end(one))
  }

  private ask(
    one: Followed,
    phase: QueueReading["phase"],
    then: (isLimited: boolean, triedTs: number) => void
  ): void {
    const { clock } = this.options
    const { gateway, order } = one
    const reading = missing(one, phase, "There was no answer in time.")
    const triedTs = clock.now()
    reading.askedTs = triedTs
    one.queue.push(reading)
    one.isAsking = true
    let isDone = false
    const answered = (answer: QueueAnswer | null): void => {
      if (isDone) return
      isDone = true
      stop()
      one.isAsking = false
      if (answer) {
        const { position, error, reach } = answer
        // A gateway gives up on a slow exchange by itself, and that is no answer.
        if (reach === "answered") reading.answeredTs = clock.now()
        if (reach === "kept") reading.askedTs = null
        Object.assign(reading, { position, error })
      }
      reading.book = this.bookOf(one.request)
      then(answer?.isLimited ?? false, triedTs)
    }
    const stop = clock.after(NO_ANSWER_MS, () => answered(null))
    const failed = (error: unknown): void =>
      answered({
        ...{ position: null, error: String(error) },
        ...{ reach: "sent", isLimited: false },
      })
    try {
      const asked = gateway.queuePositionOf?.(order?.orderId ?? "")
      if (asked) asked.then(answered, failed)
      else failed("This gateway cannot ask.")
    } catch (error) {
      failed(error)
    }
  }

  private end(one: Followed): void {
    const { request, gateway, order, paper } = one
    const { clientId, ticker, book, price, qty } = request
    const { tif, postOnly, reduceOnly, expiresTs } = request
    if (!this.followed.delete(clientId)) return
    one.stopWaiting()
    quietly(() => {
      // The gateway turned it down itself, so there was no order.
      if (gateway.reachOf?.(clientId) === "kept") return
      one.keep({
        ...{ kind: "order", ts: one.sentTs, runId: null, mode: gateway.mode },
        ...{ clientId, orderId: order?.orderId ?? null },
        ...{ ticker, book, price, qty, tif, postOnly, reduceOnly, expiresTs },
        status: order?.status ?? "pending",
        filledQty: order?.filledQty ?? 0,
        ...{ error: order?.error ?? null, overTs: one.overTs },
        times: this.options.momentsOf(clientId),
        ...{ before: one.before },
        ...{ acceptedTs: one.acceptedTs, accepted: one.accepted },
        ...(one.queue.length > 0 && { queue: one.queue }),
        ...(paper && { paper }),
      })
    })
  }
}

const asksExchange = ({ gateway }: Followed): boolean =>
  gateway.mode !== "paper" && gateway.queuePositionOf !== undefined

const missing = (
  { request, order }: Followed,
  phase: QueueReading["phase"],
  error: string
): QueueReading => ({
  ...{ phase, askedTs: null, answeredTs: null },
  ...{ position: null, unit: "contracts", error },
  remainingQty: request.qty - (order?.filledQty ?? 0),
  book: null,
})

function addStep(paper: PaperNote, step: PaperStep): void {
  switch (step.kind) {
    case "arrived":
      paper.arrivesTs = step.ts
      paper.arrival = step.picture
      return
    case "queue": {
      const { kind: _kind, clientId: _id, ...move } = step
      if (paper.queue.length < MOST_MOVES) paper.queue.push(move)
      else paper.queueLeftOut++
      return
    }
    case "fill": {
      const { kind: _kind, clientId: _id, ...fill } = step
      paper.fills.push(fill)
      return
    }
    case "sent":
      return
  }
}
