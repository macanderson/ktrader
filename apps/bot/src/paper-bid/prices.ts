/** Bitstamp's closes, as the experiment own-bid-in-front-in-wide-5-pm-books reads them: this one exchange alone. */
import { LOOK_BACK, MINUTE, QUARTER } from "./forecast"
import type { Closes } from "./forecast"

const PAGE = 1_000

export interface PricesAt {
  /** The coin's price at the end of the minute. */
  price: number
  quarters: Closes
}

export class BitstampPrices {
  private readonly quarters = new Map<number, number>()

  constructor(
    /** Such as "ethusd". */
    private readonly pair: string,
    private readonly fetch: typeof globalThis.fetch = globalThis.fetch
  ) {}

  /** Null while Bitstamp does not have the candle that ended at `minuteTs`, which takes some seconds. */
  async at(minuteTs: number): Promise<PricesAt | null> {
    const price = (await this.read(MINUTE, 3)).get(minuteTs)
    if (price === undefined) return null
    const quarterTs = Math.floor(minuteTs / QUARTER) * QUARTER
    if (!this.quarters.has(quarterTs)) await this.readQuarters(quarterTs)
    return this.quarters.has(quarterTs)
      ? { price, quarters: this.quarters }
      : null
  }

  private async readQuarters(toTs: number): Promise<void> {
    const oldest = toTs - LOOK_BACK - 96 * QUARTER
    const known = Math.max(oldest, ...this.quarters.keys())
    const found = new Map<number, number>()
    // The last ones are read again: the newest may have been read before its last trade was in it.
    for (let ts = known - 2 * QUARTER; ts < toTs; ts += PAGE * QUARTER)
      for (const [end, close] of await this.read(QUARTER, PAGE, ts))
        if (end <= toTs) found.set(end, close)
    if (!found.has(toTs)) return
    for (const [end, close] of found) this.quarters.set(end, close)
    // A quarter hour without a candle had no trade, so the price stayed.
    let close: number | undefined
    for (let end = oldest - 2 * QUARTER; end <= toTs; end += QUARTER) {
      close = this.quarters.get(end) ?? close
      if (close !== undefined) this.quarters.set(end, close)
    }
    for (const end of this.quarters.keys())
      if (end < oldest - 2 * QUARTER) this.quarters.delete(end)
  }

  /** Closes by the end of their candle. The last one may still be running. */
  private async read(
    step: number,
    limit: number,
    startTs?: number
  ): Promise<Map<number, number>> {
    const start = startTs === undefined ? "" : `&start=${startTs / 1_000}`
    const response = await this.fetch(
      `https://www.bitstamp.net/api/v2/ohlc/${this.pair}/?step=${step / 1_000}&limit=${limit}${start}`,
      { signal: AbortSignal.timeout(5_000) }
    )
    if (!response.ok)
      throw new Error(`Bitstamp answered with ${response.status}.`)
    const body = (await response.json()) as {
      data?: { ohlc?: { timestamp: string; close: string }[] }
    }
    if (!body.data?.ohlc) throw new Error("Bitstamp's answer has no candles.")
    return new Map(
      body.data.ohlc
        .map(({ timestamp, close }): [number, number] => [
          Number(timestamp) * 1_000 + step,
          Number(close),
        ])
        .filter(([, close]) => close > 0)
    )
  }
}
