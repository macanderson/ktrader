/**
 * The live price of underlyings that are no coin, for the odds of a package: every second
 * that `startUnderlyingRates` brings becomes one reading of an index, once and in order. A
 * thread that trades has one of these as soon as a strategy of a package asks for odds,
 * and never before.
 *
 * A second that is missing stays missing, and one that comes after a later one is left
 * out. Nothing is ever sent again as if it were new.
 */
import type { LiveEventOf } from "@ktrader/core"
import { underlyingChartOf } from "@ktrader/kalshi/underlying-charts"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import type { Clock } from "@ktrader/live/clock"
import { startUnderlyingRates } from "@ktrader/live/underlying-rate"
import type { UnderlyingRates } from "@ktrader/live/underlying-rate"

import { inputNews } from "./inputs"
import type { Log } from "./log"

/** An answer that lacks the second in which its minute ended is asked for again after this long. A turn waits 4 seconds for that second. */
const AGAIN_MS = 1_200
/** Nobody has asked for so long: no strategy goes by it any more. A question begins it anew, with the hour before. */
const IDLE_MS = 86_400_000

export interface UnderlyingSecondsOptions {
  /** Its budget is shared with the other public reads of the thread. */
  rest: Pick<KalshiRest, "read">
  clock: Clock
  log: Log
  onIndex: (event: LiveEventOf<"index">) => void
}

interface Followed {
  rates: UnderlyingRates
  /** The end of the newest second that was sent. */
  sentTs: number
  /** When somebody last asked. */
  wantedTs: number
  tell: ReturnType<typeof inputNews>
}

export class UnderlyingSeconds {
  private readonly followed = new Map<string, Followed>()

  constructor(private readonly options: UnderlyingSecondsOptions) {}

  /** A package is asked about a contract on this. It is followed from now on when it is no coin and Kalshi draws its seconds. */
  want(id: string | undefined): void {
    if (id === undefined) return
    const { clock, log, rest } = this.options
    const known = this.followed.get(id)
    if (known) {
      known.wantedTs = clock.now()
      return
    }
    const row = underlyingChartOf(id)
    if (!row || row.seconds === null) return
    this.followed.set(id, {
      rates: startUnderlyingRates({
        ...{ rest, clock, rows: [row], againMs: AGAIN_MS },
        onRead: () => this.send(id),
      }),
      ...{ sentTs: -Infinity, wantedTs: clock.now() },
      tell: inputNews(log, `The live price of ${row.name}`),
    })
  }

  stop(): void {
    for (const { rates } of this.followed.values()) rates.stop()
    this.followed.clear()
  }

  private send(id: string): void {
    const own = this.followed.get(id)
    if (!own) return
    const now = this.options.clock.now()
    if (now - own.wantedTs > IDLE_MS) {
      own.rates.stop()
      this.followed.delete(id)
      return
    }
    for (const { ts, value } of own.rates.values(id)) {
      if (ts <= own.sentTs) continue
      own.sentTs = ts
      this.options.onIndex({
        ...{ type: "index", coin: id },
        tick: { ts, value, source: "official" },
      })
    }
    own.tell(own.rates.state(id).problem, now)
  }
}
