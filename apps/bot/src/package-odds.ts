/**
 * The odds of a rule that goes by a package of contract types (`entry.numbers` "package"),
 * as a thread that trades sees them. The package itself is never loaded in such a thread:
 *
 * - `package-odds.ts` (here): a thread that trades asks for odds and keeps the last answer.
 *   It waits for nothing. Without a usable answer the rule has no odds and buys nothing,
 *   as one that goes by the nightly numbers does without a night.
 * - `package-odds-main.ts`: a process of its own, which loads the packages and answers,
 *   with `package-models.ts`. A model that works for seconds, never comes back, throws or
 *   runs out of memory can take that process along and no thread of the bot.
 * - `package-process.ts`: the first thread starts that one at the first question, and ends
 *   one that hangs. While no run has such a rule nobody asks, so nothing is started.
 *
 * The threads hear each other on a `BroadcastChannel`, and the process is put on it by
 * `package-bridge.ts`. A question
 * says all that it is about, so that one which gets lost costs nothing but time. What a model
 * cannot hear from a question comes another way: `package-memory.ts`.
 */
import type { LiveEventOf, MarketSpec, MarketView, Quote } from "@ktrader/core"
import { BITCOIN } from "@ktrader/kalshi/coins"

import type { WantsMemory } from "./package-memory"

/** One question, about one contract. */
export interface PackageAsk {
  kind: "ask"
  /** Who asks: `PackageOdds` has a name of its own in every thread. */
  from: string
  /** The moment that the odds are wanted for, by the clock that ages are measured with. */
  now: number
  /** The newest whole minute in the readings of its underlying that this thread has sent. Null before the first. */
  minuteTs: number | null
  spec: MarketSpec
  quote: Quote | null
  /** Every reading of an index that came since the last question of this thread, oldest first, of every underlying. `coin` names it. */
  index: readonly LiveEventOf<"index">[]
}

/** What a package says about one contract. */
export type PackageSays =
  | {
      /** `ContractType.modelVersion` of whoever gave the odds. */
      modelVersion: string
      model: number | null
      blended: number | null
      /** `ContractView.why`: what the model itself says about why it has none. */
      why?: string
    }
  /** Why there can be no odds, in words for the owner. */
  | { problem: string }

export interface PackageAnswer {
  kind: "answer"
  /** `from`, `now` and `minuteTs` of the question. */
  to: string
  now: number
  minuteTs: number | null
  ticker: string
  says: PackageSays
}

/** Readings that go without a question, because none has gone out for long and a model has to hear them all. */
export interface PackageHeard {
  kind: "heard"
  index: PackageAsk["index"]
}

/** `WantsMemory` is said here too, for the first thread: it then starts the process that keeps memories. */
export type PackageNews =
  PackageAsk | PackageHeard | PackageAnswer | WantsMemory

/** The name of the channel that all threads of the process open. */
export const PACKAGE_WIRE = "ktrader-package-odds"
/** The channel for what a model cannot hear: see `package-memory.ts`. No thread that trades opens it. */
export const MEMORY_WIRE = "ktrader-package-memory"

/** The way to the process with the packages, and from it. Everybody on it hears everybody else. */
export interface PackageWire<News = PackageNews> {
  post: (news: News) => void
  onNews: (listener: (news: News) => void) => void
}

/** What a rule sees of a contract. Without usable odds both are null. */
export interface SeenOdds {
  model: number | null
  blended: number | null
  /** As `MarketView.minuteTs`: the newest whole minute whose index reading the model had. */
  minuteTs: number | null
  /** Why there are no odds, in words for the owner. Null while there are some, and for as long as it is too early to tell. */
  problem: string | null
}

/** The shortest time between two questions about one contract. Each look of a trader can ask, and it looks four times a second at least. */
export const ASK_EVERY_MS = 200
/** Odds from longer ago are none. The contract and its underlying have moved on. */
export const OLDEST_ODDS_MS = 2_000
/** A question without an answer is asked again after this long: it can have been lost while the other process was starting. */
export const ASK_AGAIN_MS = 5_000
/** Without usable odds for this long the rule is refused in words. Until then it only buys nothing: a start and a look at new data take a moment. */
export const NO_ODDS_MS = 10_000
/** Nobody asked about the contract for this long: it has closed, or its strategy has ended. */
const FORGET_MS = 60_000
/** Each question takes the readings with it. So many go without one: nobody asks while no contract is open, and they may not be missing later. */
export const READINGS_KEPT = 1_000
const MINUTE_MS = 60_000

interface Asked {
  /** When the question went out that nobody has answered. */
  waitingTs: number | null
  /** When the last question went out. */
  askedTs: number
  /** Since when there are no usable odds. Null while there are. */
  withoutTs: number | null
  answer: PackageAnswer | null
  wake: () => void
}

/** What a reading or a contract is about. Bitcoin's name no coin. */
export const underlyingOf = ({
  coin = BITCOIN.id,
}: {
  coin?: string
}): string => coin

const NONE = { model: null, blended: null, minuteTs: null }

/** One for each thread that trades. Times are those of the trader's clock. */
export class PackageOdds {
  private readonly asked = new Map<string, Asked>()
  private readings: LiveEventOf<"index">[] = []
  /** When the newest reading of each underlying was taken. */
  private readonly newest = new Map<string, number>()
  private isAsking = false

  /** @param name Tells this thread from the others of the process. */
  constructor(
    private readonly wire: PackageWire,
    private readonly name: string
  ) {
    wire.onNews((news) => {
      if (news.kind === "answer" && news.to === name) this.take(news)
    })
  }

  /** Takes in a reading of an index. It keeps none before a rule of this thread has asked. */
  hear(event: LiveEventOf<"index">): void {
    if (!this.isAsking) return
    this.readings.push(event)
    const id = underlyingOf(event)
    const { ts } = event.tick
    this.newest.set(id, Math.max(ts, this.newest.get(id) ?? ts))
    if (this.readings.length < READINGS_KEPT) return
    this.wire.post({ kind: "heard", index: this.readings })
    this.readings = []
  }

  /**
   * The odds of one contract for a rule that was made for `modelVersion`, as far as they
   * are at hand. Asks for newer ones.
   *
   * @param wake Called when odds have come that are worth another look.
   */
  oddsOf(
    view: Pick<
      MarketView,
      "ts" | "spec" | "bid" | "ask" | "bidQty" | "askQty" | "quoteAgeMs"
    >,
    modelVersion: string,
    wake: () => void = () => undefined
  ): SeenOdds {
    const { ts: now, spec } = view
    this.isAsking = true
    this.forget(now)
    const known = this.asked.get(spec.ticker) ?? {
      waitingTs: null,
      askedTs: -Infinity,
      withoutTs: now,
      answer: null,
      wake,
    }
    this.asked.set(spec.ticker, known)
    known.wake = wake
    this.ask(known, view)
    return this.seen(known, spec, modelVersion, now)
  }

  private ask(known: Asked, view: Parameters<PackageOdds["oddsOf"]>[0]): void {
    const { ts: now, spec, quoteAgeMs } = view
    const { waitingTs, askedTs } = known
    // The computer's clock can be set back. Then the last question lies ahead and says nothing.
    const since = Math.abs(now - askedTs)
    if (since < (waitingTs === null ? ASK_EVERY_MS : ASK_AGAIN_MS)) return
    known.askedTs = now
    known.waitingTs = waitingTs ?? now
    const reading = this.newest.get(underlyingOf(spec))
    const minuteTs =
      reading === undefined ? null : Math.floor(reading / MINUTE_MS) * MINUTE_MS
    const { bid, ask, bidQty, askQty } = view
    const index = this.readings
    this.readings = []
    this.wire.post({
      ...{ kind: "ask", from: this.name, now, minuteTs, spec, index },
      quote: Number.isFinite(quoteAgeMs)
        ? {
            ...{ ticker: spec.ticker, ts: now - quoteAgeMs },
            ...{ bid, ask, bidQty, askQty, last: null },
          }
        : null,
    })
  }

  private take(answer: PackageAnswer): void {
    const known = this.asked.get(answer.ticker)
    if (!known) return
    const before = known.answer
    known.waitingTs = null
    known.answer = answer
    // Otherwise the next look comes soon enough.
    const isNews =
      before === null ||
      before.minuteTs !== answer.minuteTs ||
      answer.now - before.now > OLDEST_ODDS_MS
    if (isNews) known.wake()
  }

  private seen(
    known: Asked,
    { ticker }: MarketSpec,
    wanted: string,
    now: number
  ): SeenOdds {
    const { answer } = known
    const isFresh =
      answer !== null && Math.abs(now - answer.now) <= OLDEST_ODDS_MS
    if (isFresh) {
      const { says, minuteTs } = answer
      if ("problem" in says) return { ...NONE, problem: says.problem }
      if (says.modelVersion !== wanted)
        return { ...NONE, problem: otherModel(wanted, says.modelVersion) }
      if (says.model !== null || says.blended !== null) {
        known.withoutTs = null
        const { model, blended } = says
        return { model, blended, minuteTs, problem: null }
      }
    }
    known.withoutTs ??= now
    const isLong = now - known.withoutTs >= NO_ODDS_MS
    return {
      ...NONE,
      problem: !isLong
        ? null
        : isFresh
          ? `The package has no odds for ${ticker} right now: ${whyNone(answer.says)}. ${BUYS_NOTHING}`
          : `The package does not answer in time. Its model is busy, or it is being started again. ${BUYS_NOTHING}`,
    }
  }

  private forget(now: number): void {
    for (const [ticker, { askedTs }] of this.asked)
      if (now - askedTs > FORGET_MS) this.asked.delete(ticker)
  }
}

const whyNone = (says: PackageSays): string =>
  ("why" in says ? says.why : undefined) ??
  "its model does not say why. It may lack a new price of the underlying"

const BUYS_NOTHING = "The strategy buys nothing until there are odds."

const otherModel = (wanted: string, given: string): string =>
  `This strategy was made for the model ${wanted}, and the package on this server has ${given}. Choose the version of the strategy for that model, or the version of the bot with the other package.`
