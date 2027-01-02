/**
 * When a trader looks. An event about a market that it follows starts the next
 * look at once, and so does the exact end of a turn. While nothing happens it
 * still looks every quarter of a second, because some work has no event: an answer
 * that never came, a wait that is over.
 *
 * Looks never overlap. What happens during a look starts one more right after it,
 * however much it was. Events that arrive together make one look.
 */
import type { LiveEvent, MarketSpec, Rule } from "@ktrader/core"
import { followsChanges } from "@ktrader/core/rule"
import { sinceTurn } from "@ktrader/core/sim/rule-engine"
import type { Clock } from "@ktrader/live/clock"

/** The longest time between two looks. */
export const LOOK_EVERY_MS = 250
/** The shortest time from one look to the next. In a storm of events a look sees what has gathered since the last one. */
const LOOK_GAP_MS = 20

export interface LookLoop {
  /** Something happened that is worth a look. */
  wake(): void
  /**
   * Calls back at the moment when a look would have begun, had something called for one now.
   * For measuring alone: it starts no look and moves none. What it calls may not throw.
   */
  wouldLook(begins: () => void): void
  /** Looks until `isOver`. */
  run(): Promise<void>
}

export interface LookLoopOptions {
  clock: Clock
  /** One look. It never throws. */
  look: (now: number) => Promise<void>
  isOver: () => boolean
  /** The end of the first turn after `ts`. Null when no rule trades in turns. */
  nextTurn: (ts: number) => number | null
}

export function lookLoop(options: LookLoopOptions): LookLoop {
  const { clock, look, isOver, nextTurn } = options
  let isWanted = false
  /** Set while the loop waits for its next look. */
  let hurry: (() => void) | null = null
  /** Who waits to hear when a look would have begun. */
  let asking: (() => void)[] = []
  /** Set while the loop waits for its next look: finds that moment. */
  let find: (() => void) | null = null

  const answer = (): void => {
    const all = asking
    asking = []
    for (const begins of all) begins()
  }
  /** Goes the way of `hurry`, beside it. */
  const finder = (started: number): (() => void) => {
    const look = (): void => {
      // One that is left over from an earlier pause says nothing about this one.
      if (find !== mine) return
      answer()
    }
    const mine = (): void => {
      const leftMs = Math.min(started + LOOK_GAP_MS - clock.now(), LOOK_GAP_MS)
      if (leftMs > 0) clock.after(leftMs, look)
      else setImmediate(look)
    }
    return mine
  }

  const pause = (started: number): Promise<void> =>
    new Promise((resolve) => {
      const cancels: (() => void)[] = []
      const go = (): void => {
        hurry = null
        for (const cancel of cancels) cancel()
        resolve()
      }
      const at = (ts: number): void => {
        // The clock can be set back during a look. Then `ts` lies far ahead, and the bot would stand still until it comes.
        const wait = Math.min(ts - clock.now(), LOOK_EVERY_MS)
        cancels.push(clock.after(Math.max(0, wait), go))
      }
      at(Math.min(started + LOOK_EVERY_MS, nextTurn(started) ?? Infinity))
      hurry = () => {
        hurry = null
        if (clock.now() < started + LOOK_GAP_MS) at(started + LOOK_GAP_MS)
        // After everything that arrived together with this event.
        else {
          const soon = setImmediate(go)
          // The timer can end this pause first. Left alone, this would then end the haste of the next one.
          cancels.push(() => {
            clearImmediate(soon)
          })
        }
      }
      if (isWanted) hurry()
      find = finder(started)
      if (asking.length > 0) find()
    })

  return {
    wake() {
      isWanted = true
      hurry?.()
    },
    wouldLook(begins) {
      asking.push(begins)
      find?.()
    },
    async run() {
      while (!isOver()) {
        isWanted = false
        const started = clock.now()
        // A look that begins anyway is the one that it would have been.
        find = null
        answer()
        await look(started)
        if (isOver()) return
        await pause(started)
      }
    },
  }
}

/** A rule that trades in turns, and the series it trades. */
export interface TurnRule {
  rule: { every?: number | undefined }
  markets: readonly { series: string }[]
}

/** The series on which a rule follows every change of the market, and not its turns alone. */
export const seriesAtChanges = (
  legs: readonly {
    rule: Pick<Rule, "pace">
    markets: readonly { series: string }[]
  }[]
): Set<string> =>
  new Set(
    legs
      .filter(({ rule }) => followsChanges(rule))
      .flatMap(({ markets }) => markets.map(({ series }) => series))
  )

/** The markets of the stream, as far as the looks need them. */
export class FollowedMarkets {
  private readonly specs = new Map<string, MarketSpec>()

  hear(event: LiveEvent): void {
    if (event.type !== "markets") return
    for (const spec of event.markets) this.specs.set(spec.ticker, spec)
  }

  /** Markets that have closed say nothing about a turn any more. */
  forget(now: number): void {
    for (const [ticker, { closeTs }] of this.specs)
      if (closeTs < now - 60_000) this.specs.delete(ticker)
  }

  /** Whether an event is about a market of one of these series. */
  isAbout(event: LiveEvent, series: ReadonlySet<string>): boolean {
    const follows = (ticker: string): boolean =>
      series.has(this.specs.get(ticker)?.seriesTicker ?? "")
    switch (event.type) {
      case "quotes":
        return event.quotes.some(({ ticker }) => follows(ticker))
      case "book":
        return follows(event.book.ticker)
      case "markets":
        return event.markets.some(({ seriesTicker }) =>
          series.has(seriesTicker)
        )
      // The odds of every market rest on it.
      case "index":
        return series.size > 0
      // Trades of the past, the stream's own news and the health of the feeds move no price.
      case "prints":
      case "hello":
      case "health":
      case "bye":
        return false
    }
  }

  /** The end of the first turn after `ts`. The turns are counted back from the close. */
  nextTurn(legs: readonly TurnRule[], ts: number): number | null {
    let next: number | null = null
    for (const { rule, markets } of legs) {
      if (rule.every === undefined) continue
      const everyMs = rule.every * 1_000
      for (const { seriesTicker, closeTs, openTs } of this.specs.values()) {
        if (closeTs <= ts || openTs > ts + LOOK_EVERY_MS) continue
        if (!markets.some(({ series }) => series === seriesTicker)) continue
        const turn = ts - sinceTurn(everyMs, closeTs, ts) + everyMs
        next = Math.min(next ?? turn, turn)
      }
    }
    return next
  }
}
