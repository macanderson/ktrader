/**
 * One picture of the market, on the server.
 *
 * A function cannot keep a hub running between two calls, so every job that
 * needs prices starts one, feeds the same engine the browser's worker runs,
 * reads it once and stops the hub again. Nothing stays open after the answer.
 */
import type { Desk, LiveEvent } from "@ktrader/core"
import type { Engine } from "@ktrader/core/live/engine"

import type { Clock } from "../clock"
import type { Hub } from "../hub"
import { sleep } from "./report"

/** How often to look whether the picture is whole. */
const LOOK_EVERY_MS = 250

export interface DeskRequest {
  /** A hub that nobody else uses. It is started here and stopped before the answer. */
  openHub: () => Hub
  /** Gets every event. Whoever made it can still ask it for features afterwards. */
  engine: Engine
  clock: Clock
  /**
   * How long to keep listening after the first Bitcoin price. Zero for a job that
   * only needs Kalshi's prices. Odds need more: Bitcoin's move over the last ten
   * seconds is one of the things they rest on.
   */
  listenMs: number
  /** Whether a Bitcoin price is needed at all. */
  needsIndex: boolean
  /** Read at this moment at the latest, with whatever is there. */
  until: number
  /** Runs right before the read, for inputs that should be as new as possible. */
  beforeRead?: () => Promise<void>
  signal?: AbortSignal
}

export interface DeskReading {
  /** The moment of the read. Ask the engine for features at this moment only. */
  ts: number
  desk: Desk
  /** False when time ran out before contracts, prices, trades and Bitcoin were all in. */
  isWhole: boolean
}

export async function readDesk(request: DeskRequest): Promise<DeskReading> {
  const { engine, clock, listenMs, needsIndex, until, signal } = request
  const heard = { markets: false, quotes: false, prints: false }
  let indexTs: number | null = null

  const listen = (event: LiveEvent): void => {
    engine.push(event)
    if (event.type === "hello") {
      heard.markets = heard.quotes = heard.prints = false
      indexTs = null
    } else if (event.type === "markets")
      heard.markets = event.markets.length > 0
    else if (event.type === "quotes") heard.quotes ||= event.quotes.length > 0
    else if (event.type === "prints") heard.prints = true
    else if (event.type === "index") indexTs ??= clock.now()
  }
  const isWhole = (): boolean =>
    heard.markets &&
    heard.quotes &&
    heard.prints &&
    (!needsIndex || (indexTs !== null && clock.now() - indexTs >= listenMs))

  const hub = request.openHub()
  let leave: (() => void) | null = null
  try {
    hub.snapshot().forEach(listen)
    leave = hub.on(listen)
    hub.start()
    while (!isWhole() && clock.now() < until && !signal?.aborted)
      await sleep(clock, Math.min(LOOK_EVERY_MS, until - clock.now()))
    await request.beforeRead?.()
    const ts = clock.now()
    return { ts, desk: engine.read(ts).desk, isWhole: isWhole() }
  } finally {
    leave?.()
    hub.stop()
  }
}
