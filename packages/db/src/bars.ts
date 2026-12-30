/**
 * Finished markets packed into one file for the backtester: a small JSON header,
 * then the raw numbers, low byte first as on every phone, laptop and server in
 * use. Unpacking copies nothing, so a phone gets through a year of windows in an
 * instant. No `node:` imports: the browser worker unpacks what the server packed.
 *
 * A market can also have the odds of the nightly numbers (`MarketBars.nightly`). They
 * are one more column at its end, and then the file has a mark of its own. A file
 * without them is the same to the last byte as before there were any.
 */
import type { MarketBars } from "@ktrader/core"

type Columns = Pick<
  MarketBars,
  "index" | "history" | "bigNet" | "bid" | "ask" | "low" | "high" | "odds"
>
type Header = Omit<MarketBars, keyof Columns | "nightly"> & {
  bars: number
  before: number
  /** Without its column, which is there when this is. */
  nightly?: Omit<NonNullable<MarketBars["nightly"]>, "odds">
}

/** "KTB2" in the first four bytes. Change the digit when the layout changes. */
const MARK = 0x3242_544b
/** "KTB3": some of the markets have the odds of the nightly numbers too. */
const NIGHTLY_MARK = 0x3342_544b
/** A column has to start at a multiple of its number size, and the widest number takes 8 bytes. */
const align = (at: number): number => Math.ceil(at / 8) * 8
/** One bar is a Float64, a Float32 and five Uint16, or six with the nightly odds. */
const sizeOf = ({ bars, before, nightly }: Header): number =>
  align(bars * (nightly ? 24 : 22) + before * 8)

export function packBars(markets: readonly MarketBars[]): Uint8Array {
  const headers = markets.map((market): Header => {
    const { index, history, bigNet, bid, ask, low, high, odds, ...others } =
      market
    const { nightly, ...rest } = others
    for (const column of [bigNet, bid, ask, low, high, odds, nightly?.odds])
      if (column && column.length !== index.length)
        throw new Error(`${market.ticker} has columns of different lengths`)
    const sizes = { bars: index.length, before: history.length }
    if (!nightly) return { ...rest, ...sizes }
    const { odds: _, ...said } = nightly
    return { ...rest, ...sizes, nightly: said }
  })
  const json = new TextEncoder().encode(JSON.stringify(headers))
  let at = align(8 + json.length)
  const bytes = new Uint8Array(
    headers.reduce((sum, header) => sum + sizeOf(header), at)
  )
  const start = new DataView(bytes.buffer)
  const hasNightly = headers.some(({ nightly }) => nightly)
  start.setUint32(0, hasNightly ? NIGHTLY_MARK : MARK, true)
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
      ...(market.nightly ? [market.nightly.odds] : []),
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
  if (![MARK, NIGHTLY_MARK].includes(start.getUint32(0, true)))
    throw new Error("not a file of bars")
  const length = start.getUint32(4, true)
  const json = new TextDecoder().decode(
    new Uint8Array(buffer, byteOffset + 8, length)
  )

  let at = align(8 + length)
  const markets = (JSON.parse(json) as Header[]).map(
    (header): MarketBars => {
      const { bars, before, nightly, ...rest } = header
      let next = byteOffset + at
      const from = (bytes: number): number => {
        next += bytes
        return next - bytes
      }
      at += sizeOf(header)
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
        ...(nightly && {
          nightly: {
            ...nightly,
            odds: new Uint16Array(buffer, from(bars * 2), bars),
          },
        }),
      }
    }
  )
  if (at !== byteLength) throw new Error("a file of bars has been cut short")
  return markets
}
