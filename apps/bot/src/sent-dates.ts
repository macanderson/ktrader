/**
 * When the bot's own orders left, by its clock as it runs now.
 *
 * The books keep the date that an order got when it left: the exchange, the signal log,
 * and the history go by it. Once the clock was set back, that date lies ahead, or less
 * far back than the order really is. So whoever asks how long ago an order left asks here.
 */
import type { Order } from "@ktrader/core"
import type { OrderLedger } from "@ktrader/core/risk/order-machine"

export class SentDates {
  /** Only what left before the clock was set back. Every other date in the books is right. */
  private moved: ReadonlyMap<string, number> = new Map()

  of({ clientId, createdTs }: Pick<Order, "clientId" | "createdTs">): number {
    return this.moved.get(clientId) ?? createdTs
  }

  /** The same order, dated by the clock as it runs now. */
  dated<T extends Order>(order: T): T {
    const createdTs = this.of(order)
    return createdTs === order.createdTs ? order : { ...order, createdTs }
  }

  /** The clock was set back by `ms`, after everything in these books had left. */
  setBack(ledger: OrderLedger, ms: number): void {
    this.moved = new Map(
      Object.values(ledger).map(({ order }) => [
        order.clientId,
        this.of(order) - ms,
      ])
    )
  }

  /**
   * The books come from another process. A date ahead of `now` in them is from before the
   * clock was set back. By how much, only that process saw. The newest order left by now
   * at the latest, and the others as long before it as their dates say.
   */
  takeOver(ledger: OrderLedger, now: number): void {
    this.moved = new Map()
    const newest = Math.max(
      now,
      ...Object.values(ledger).map(({ order }) => order.createdTs)
    )
    if (newest > now) this.setBack(ledger, newest - now)
  }
}
