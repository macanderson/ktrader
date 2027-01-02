/**
 * How long an order takes from the index and the price to the exchange's answer. Seven
 * moments, by the bot's clock:
 *
 * - `indexTs`: the second that the index reading in the odds describes.
 * - `indexHeardTs`: that reading came in. What passes before it is not the bot's.
 * - `priceTs`: the newest price of its market that the decision could see came in.
 * - `decidedTs`: the decision was made and handed over to be saved.
 * - `savedTs`: the books with the order in them were safe.
 * - `sentTs`: the order was handed to the place to trade.
 * - `answeredTs`: the exchange had said something of the order, in its answer or on its stream.
 *
 * Two more say how fast the bot reacts (`packages/core/src/records/reaction.ts`): `lookTs`, when
 * the look began that decided the order, and `exchangeTs`, when the exchange says it took the order in.
 *
 * An order that the gateway turned down itself has none of them (`OrderGateway.reachOf`): it
 * would count as answered at once. Every other order has them in the live log (`order_times`). The trader puts those of a signal's
 * order into the signal log too, where `bot_delays` reads them by the day.
 *
 * Nothing here is waited for, and nothing here can hold an order up.
 */
import type {
  LiveEvent,
  Order,
  OrderGateway,
  OrderLineTimes,
  OrderReach,
  OrderRequest,
} from "@ktrader/core"
import { confirmedTs } from "@ktrader/core/market"
import { BITCOIN } from "@ktrader/core/pricing/volatility-coins"
import type { Times } from "@ktrader/core/records/speed"
import type { DocumentStore } from "@ktrader/db"

export interface FiveTimes {
  /** Null when no price of this market was heard. */
  priceTs: number | null
  /** Null when the save was too long ago to be known. */
  decidedTs: number | null
  savedTs: number | null
  sentTs: number
  /** Null when no answer came. */
  answeredTs: number | null
}

/** The five, and the index reading that the decision rests on. */
export interface OrderMoments extends FiveTimes {
  /** Null when the rule had no odds, or while nobody can tell how old the reading is. */
  indexTs: number | null
  indexHeardTs: number | null
  /** Left out when nobody told it, as for a sale. */
  lookTs?: number
  /** By the exchange's own clock. Left out until it has said so, and on paper. */
  exchangeTs?: number
}

/** What the trader needs of `OrderTimes`. */
export interface OrderClock {
  /**
   * Notes which index reading an order rests on: `MarketView.indexTs` of the coin's market.
   * `lookTs` is when the look began that decided it. Left out for a sale, which does not wait for the log.
   */
  decided(
    clientId: string,
    coin: string | null,
    indexTs: number | null | undefined,
    lookTs?: number
  ): void
  /** What is known of an order by now. Null for one that never left, or that left before a restart. */
  momentsOf(clientId: string): OrderMoments | null
  /** When the order was handed to the place to trade, also of one that was turned down there: `momentsOf` leaves that one out. Null before that, and after a restart. */
  leftTs(clientId: string): number | null
}

type IndexMoments = Pick<OrderMoments, "indexTs" | "indexHeardTs" | "lookTs">

const NO_INDEX: IndexMoments = { indexTs: null, indexHeardTs: null }

/** Odds need a reading that is at most two seconds old. */
const READINGS_KEPT_MS = 60_000
/** Orders whose times are remembered: a bid can wait for minutes before it is over. */
const ORDERS_KEPT = 1_000
/** A time of the exchange further off than this is none. */
const MOST_APART_MS = 3_600_000
/** Orders whose saved books are held until the answer. A paper order whose run ends never gets one. */
const NOTES_KEPT = 50

/** Takes the oldest ones out of a map that is too large. */
function keepNewest(map: Map<string, unknown>, kept = ORDERS_KEPT): void {
  for (const key of map.keys()) {
    if (map.size <= kept) return
    map.delete(key)
  }
}

const readingKey = (coin: string, indexTs: number): string =>
  `${coin} ${indexTs}`

interface Save {
  body: string
  /** By market: when its newest price came in. */
  prices: ReadonlyMap<string, number>
  startedTs: number
  savedTs: number
}

/** An order waits for a few looks at most. */
const SAVES_KEPT = 20

export class OrderTimes implements OrderClock {
  private readonly prices = new Map<string, number>()
  private saves: Save[] = []

  constructor(
    private readonly now: () => number,
    private readonly tell: (clientId: string, times: OrderMoments) => void
  ) {}

  /** By coin and the moment that a reading describes: when it came in. */
  private readonly readings = new Map<string, number>()
  /** By order: what its decision went by. */
  private readonly rests = new Map<string, IndexMoments>()
  /** By order, once it has left. */
  private readonly moments = new Map<string, OrderMoments>()
  /** By order: see `leftTs`. */
  private readonly left = new Map<string, number>()
  /** By order that has left: asks its gateway when the exchange took it in. The stream can tell of the order before that is known. */
  private readonly taken = new Map<string, () => number | null>()
  /** By order, until its answer is here: looks up the save of its decision, and notes when the exchange spoke. */
  private readonly notes = new Map<
    string,
    (answeredTs: number | null) => OrderMoments
  >()

  /** When each market that has a price closes. */
  private readonly closes = new Map<string, number>()

  hear(event: LiveEvent, now: number): void {
    // Or the prices of every market there ever was would be copied at each save.
    if (event.type === "markets") {
      for (const { ticker, closeTs } of event.markets)
        this.closes.set(ticker, closeTs)
      for (const [ticker, closeTs] of this.closes)
        if (closeTs < now - 60_000) {
          this.closes.delete(ticker)
          this.prices.delete(ticker)
        }
    }
    if (event.type === "quotes")
      for (const { ticker } of event.quotes) this.prices.set(ticker, now)
    if (event.type === "book") this.prices.set(event.book.ticker, now)
    if (event.type === "index") {
      for (const [key, ts] of this.readings)
        if (ts < now - READINGS_KEPT_MS) this.readings.delete(key)
      const { coin = BITCOIN, tick } = event
      const key = readingKey(coin, Math.round(confirmedTs(tick)))
      // One that comes again was known since the first time.
      if (!this.readings.has(key)) this.readings.set(key, now)
    }
    // Its markets are listed again right after.
    if (event.type === "hello") this.prices.clear()
  }

  decided(
    clientId: string,
    coin: string | null,
    indexTs: number | null | undefined,
    lookTs?: number
  ): void {
    if (indexTs == null && lookTs === undefined) return
    const indexHeardTs =
      coin === null || indexTs == null
        ? null
        : this.readings.get(readingKey(coin, indexTs))
    this.rests.set(clientId, {
      indexTs: indexTs ?? null,
      indexHeardTs: indexHeardTs ?? null,
      ...(lookTs !== undefined && { lookTs }),
    })
    keepNewest(this.rests)
  }

  momentsOf(clientId: string): OrderMoments | null {
    const moments = this.moments.get(clientId)
    if (!moments) return null
    const exchangeTs = this.taken.get(clientId)?.() ?? null
    return exchangeTs === null ? moments : { ...moments, exchangeTs }
  }

  leftTs(clientId: string): number | null {
    return this.left.get(clientId) ?? null
  }

  /** The same store. It notes when the books are saved. */
  watch(store: DocumentStore): DocumentStore {
    return {
      kind: store.kind,
      read: (name) => store.read(name),
      write: (name, body) => store.write(name, body),
      list: (prefix, next) => store.list(prefix, next),
      remove: (names) => store.remove(names),
      compareAndSwap: async (name, body, expected) => {
        if (!name.endsWith("/state.json") || typeof body !== "string")
          return store.compareAndSwap(name, body, expected)
        const startedTs = this.now()
        const prices = new Map(this.prices)
        const etag = await store.compareAndSwap(name, body, expected)
        if (etag !== null)
          this.saves = [
            ...this.saves.slice(1 - SAVES_KEPT),
            { body, prices, startedTs, savedTs: this.now() },
          ]
        return etag
      },
    }
  }

  /** Times every order that goes through this gateway from now on. For before anybody else listens to it. */
  follow(
    gateway: Pick<
      OrderGateway,
      "place" | "onOrder" | "onFill" | "reachOf" | "exchangeTsOf"
    >
  ): void {
    const place = gateway.place.bind(gateway)
    const reachOf = (clientId: string): OrderReach =>
      gateway.reachOf?.(clientId) ?? "answered"
    gateway.place = (request) => {
      const { clientId } = request
      this.taken.set(clientId, () => gateway.exchangeTsOf?.(clientId) ?? null)
      keepNewest(this.taken)
      return this.time(request, place, reachOf)
    }
    gateway.onOrder(({ clientId, status }) => {
      if (status === "pending" || status === "unknown") return
      const reach = reachOf(clientId)
      if (reach === "kept") this.forget(clientId)
      else if (reach === "answered") this.hearOf(clientId)
    })
    gateway.onFill(({ clientId }) => {
      this.hearOf(clientId)
    })
  }

  /** Of an order that never left there is nothing to say. */
  private forget(clientId: string): void {
    this.notes.delete(clientId)
    this.moments.delete(clientId)
    this.taken.delete(clientId)
  }

  /** The stream can say what became of an order before its answer is here. */
  private hearOf(clientId: string): void {
    const moments = this.moments.get(clientId)
    if (moments?.answeredTs !== null) return
    const answeredTs = this.now()
    const note = this.notes.get(clientId)
    if (note) {
      note(answeredTs)
      this.notes.delete(clientId)
    } else this.moments.set(clientId, { ...moments, answeredTs })
  }

  /** Sends an order with `place`, and tells its times once it is answered. */
  time(
    request: OrderRequest,
    place: (request: OrderRequest) => Promise<Order>,
    reachOf: (clientId: string) => OrderReach = () => "answered"
  ): Promise<Order> {
    const sentTs = this.now()
    const { saves } = this
    const { clientId, ticker } = request
    this.left.set(clientId, sentTs)
    keepNewest(this.left)
    const note = (answeredTs: number | null): OrderMoments => {
      // The first save that has the order is the one of its decision.
      const id = JSON.stringify(clientId)
      const save = saves.find(({ body }) => body.includes(id))
      const moments = {
        ...(this.rests.get(clientId) ?? NO_INDEX),
        priceTs: save?.prices.get(ticker) ?? null,
        decidedTs: save?.startedTs ?? null,
        savedTs: save?.savedTs ?? null,
        sentTs,
        answeredTs: this.moments.get(clientId)?.answeredTs ?? answeredTs,
      }
      this.moments.set(clientId, moments)
      return moments
    }
    // Before it goes, because the stream can be faster than the answer. The save is looked
    // up afterwards: that reads through the saved books, and the order would wait for it.
    this.moments.set(clientId, {
      ...(this.rests.get(clientId) ?? NO_INDEX),
      ...{ priceTs: null, decidedTs: null, savedTs: null },
      ...{ sentTs, answeredTs: null },
    })
    keepNewest(this.moments)
    this.notes.set(clientId, note)
    keepNewest(this.notes, NOTES_KEPT)
    const answer = place(request)
    const tell = (answeredTs: number | null): void => {
      this.notes.delete(clientId)
      const moments = note(answeredTs)
      this.tell(clientId, this.momentsOf(clientId) ?? moments)
    }
    answer.then(
      ({ status }) => {
        const reach = reachOf(clientId)
        if (reach === "kept") this.forget(clientId)
        else tell(status === "unknown" || reach === "sent" ? null : this.now())
      },
      () => {
        tell(null)
      }
    )
    return answer
  }
}

/** What the signal log says of an order's times. Undefined when nothing is known of them. */
export function lineTimes(
  moments: OrderMoments | null
): OrderLineTimes | undefined {
  if (moments === null) return undefined
  const { indexTs, indexHeardTs, lookTs, sentTs, exchangeTs, answeredTs } =
    moments
  return {
    ...(indexTs !== null && { indexTs: Math.round(indexTs) }),
    ...(indexHeardTs !== null && { indexHeardTs: Math.round(indexHeardTs) }),
    ...(lookTs !== undefined && { lookTs: Math.round(lookTs) }),
    sentTs: Math.round(sentTs),
    // It comes from outside. A wrong one may never keep the line out of the log.
    ...(exchangeTs !== undefined &&
      Math.abs(exchangeTs - sentTs) < MOST_APART_MS && {
        exchangeTs: Math.round(exchangeTs),
      }),
    ...(answeredTs !== null && { answeredTs: Math.round(answeredTs) }),
  }
}

/** How long each step took, for the counts of `status.speed`. */
export function timesTaken(moments: OrderMoments): Times {
  const { indexTs, indexHeardTs, priceTs, decidedTs, savedTs } = moments
  const { sentTs, answeredTs } = moments
  const step = (from: number | null, to: number | null): number | null =>
    // The clock can be set back in between. Then nobody knows how long it took.
    from === null || to === null || to < from ? null : to - from
  return {
    decided: step(priceTs, decidedTs),
    saved: step(decidedTs, savedTs),
    sent: step(savedTs, sentTs),
    answered: step(sentTs, answeredTs),
    tick: step(indexTs, sentTs),
    heard: step(indexHeardTs, sentTs),
  }
}

/** The times as one sentence: how long each step took. */
export function timesWords(clientId: string, times: OrderMoments): string {
  const { indexTs, indexHeardTs } = times
  const { priceTs, decidedTs, savedTs, sentTs, answeredTs } = times
  const step = (from: number | null, to: number | null): string =>
    from === null || to === null ? "an unknown time" : `${to - from} ms`
  const parts = [
    `decided ${step(priceTs, decidedTs)} after the price`,
    `saved after ${step(decidedTs, savedTs)}`,
    `sent after ${step(savedTs, sentTs)}`,
    answeredTs === null
      ? "not answered"
      : `answered after ${step(sentTs, answeredTs)}`,
    ...(indexTs === null
      ? []
      : [
          `sent ${step(indexTs, sentTs)} after the second of its index and ${step(indexHeardTs, sentTs)} after that index came in`,
        ]),
  ]
  return `Order ${clientId}: ${parts.join(", ")}.`
}
