/**
 * How long an order takes from the price to the exchange's answer. Five moments,
 * by this computer's clock:
 *
 * - `priceTs`: the newest price of its market that the decision could see came in.
 * - `decidedTs`: the decision was made and handed over to be saved.
 * - `savedTs`: the books with the order in them were safe.
 * - `sentTs`: the order was handed to the place to trade.
 * - `answeredTs`: the exchange had answered.
 *
 * Nothing here is waited for, and nothing here can hold an order up.
 */
import type { LiveEvent, Order, OrderRequest } from "@ktrader/core"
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

interface Save {
  body: string
  /** By market: when its newest price came in. */
  prices: ReadonlyMap<string, number>
  startedTs: number
  savedTs: number
}

/** An order waits for a few looks at most. */
const SAVES_KEPT = 20

export class OrderTimes {
  private readonly prices = new Map<string, number>()
  private saves: Save[] = []

  constructor(
    private readonly now: () => number,
    private readonly tell: (clientId: string, times: FiveTimes) => void
  ) {}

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
    // Its markets are listed again right after.
    if (event.type === "hello") this.prices.clear()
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

  /** Sends an order with `place`, and tells its times once it is answered. */
  time(
    request: OrderRequest,
    place: (request: OrderRequest) => Promise<Order>
  ): Promise<Order> {
    const sentTs = this.now()
    const { saves } = this
    const answer = place(request)
    const { clientId, ticker } = request
    const tell = (answeredTs: number | null): void => {
      // The first save that has the order is the one of its decision.
      const id = JSON.stringify(clientId)
      const save = saves.find(({ body }) => body.includes(id))
      this.tell(clientId, {
        priceTs: save?.prices.get(ticker) ?? null,
        decidedTs: save?.startedTs ?? null,
        savedTs: save?.savedTs ?? null,
        sentTs,
        answeredTs,
      })
    }
    answer.then(
      ({ status }) => {
        tell(status === "unknown" ? null : this.now())
      },
      () => {
        tell(null)
      }
    )
    return answer
  }
}

/** The times as one sentence: how long each step took. */
export function timesWords(clientId: string, times: FiveTimes): string {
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
  ]
  return `Order ${clientId}: ${parts.join(", ")}.`
}
