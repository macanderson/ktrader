/**
 * Finished markets packed into one file for the backtester: a small JSON header,
 * then the raw numbers, low byte first as on every phone, laptop and server in
 * use. Unpacking copies nothing, so a phone gets through a year of windows in an
 * instant. No `node:` imports: the browser worker unpacks what the server packed.
 */
import type { MarketBars } from "@ktrader/core"

type Columns = Pick<
  MarketBars,
  "index" | "history" | "bigNet" | "bid" | "ask" | "low" | "high" | "odds"
>
type Header = Omit<MarketBars, keyof Columns> & { bars: number; before: number }

/** "KTB2" in the first four bytes. Change the digit when the layout changes. */
const MARK = 0x3242_544b
/** A column has to start at a multiple of its number size, and the widest number takes 8 bytes. */
const align = (at: number): number => Math.ceil(at / 8) * 8
/** One bar is a Float64, a Float32 and five Uint16. */
const sizeOf = (bars: number, before: number): number =>
  align(bars * 22 + before * 8)

export function packBars(markets: readonly MarketBars[]): Uint8Array {
  const headers = markets.map((market): Header => {
    const { index, history, bigNet, bid, ask, low, high, odds, ...rest } =
      market
    for (const column of [bigNet, bid, ask, low, high, odds])
      if (column.length !== index.length)
        throw new Error(`${market.ticker} has columns of different lengths`)
    return { ...rest, bars: index.length, before: history.length }
  })
  const json = new TextEncoder().encode(JSON.stringify(headers))
  let at = align(8 + json.length)
  const bytes = new Uint8Array(
    headers.reduce((sum, { bars, before }) => sum + sizeOf(bars, before), at)
  )
  const start = new DataView(bytes.buffer)
  start.setUint32(0, MARK, true)
  start.setUint32(4, json.length, true)
  bytes.set(json, 8)

  for (const market of markets) {
    // Widest numbers first, so that every column is aligned without gaps.
    for (const { buffer, byteOffset, byteLength } of [
      market.index,
      market.history,
      market.bigNet,
      market.bid,
      market.ask,
      market.low,
      market.high,
      market.odds,
    ]) {
      bytes.set(new Uint8Array(buffer, byteOffset, byteLength), at)
      at += byteLength
    }
    at = align(at)
  }
  return bytes
}

/** Throws when the file is damaged. The markets keep using the memory of `packed`. */
export function unpackBars(packed: Uint8Array): MarketBars[] {
  const { buffer, byteOffset, byteLength } =
    packed.byteOffset % 8 === 0 ? packed : new Uint8Array(packed)
  const start = new DataView(buffer, byteOffset, byteLength)
  if (start.getUint32(0, true) !== MARK) throw new Error("not a file of bars")
  const length = start.getUint32(4, true)
  const json = new TextDecoder().decode(
    new Uint8Array(buffer, byteOffset + 8, length)
  )

  let at = align(8 + length)
  const markets = (JSON.parse(json) as Header[]).map(
    ({ bars, before, ...rest }): MarketBars => {
      let next = byteOffset + at
      const from = (bytes: number): number => {
        next += bytes
        return next - bytes
      }
      at += sizeOf(bars, before)
      return {
        ...rest,
        index: new Float64Array(buffer, from(bars * 8), bars),
        history: new Float64Array(buffer, from(before * 8), before),
        bigNet: new Float32Array(buffer, from(bars * 4), bars),
        bid: new Uint16Array(buffer, from(bars * 2), bars),
        ask: new Uint16Array(buffer, from(bars * 2), bars),
        low: new Uint16Array(buffer, from(bars * 2), bars),
        high: new Uint16Array(buffer, from(bars * 2), bars),
        odds: new Uint16Array(buffer, from(bars * 2), bars),
      }
    }
  )
  if (at !== byteLength) throw new Error("a file of bars has been cut short")
  return markets
}
