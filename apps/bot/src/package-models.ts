/**
 * What the thread with the packages does with a question: it hands what the question says
 * to the model of that contract type, and reads the odds. One model for each contract type,
 * whoever asks, so that heavy work is done once for all bots of the process.
 *
 * Questions of several threads say nearly the same a moment apart. Only what is newer than
 * what a model has heard goes on to it.
 */
import type {
  IndexTick,
  LiveEvent,
  LiveEventOf,
  MarketSpec,
  Quote,
} from "@ktrader/core"
import { confirmedTs } from "@ktrader/core"
import type { Registry } from "@ktrader/contracts/registry"
import type {
  ContractType,
  SignalModel,
} from "@ktrader/core/platform/contract-type"

import { reasonOf, sentence } from "./log"
import { underlyingOf } from "./package-odds"
import type { PackageAsk, PackageSays } from "./package-odds"

/** A model that failed is made anew after this long. What it was fed may be what it fails on, so not at every question. */
export const NEW_MODEL_MS = 60_000
/** A contract that has closed stays this long, so that a model sees its result. */
const TAIL_MS = 180_000
/** The clocks of two threads can differ by this much without one of them having been set. */
const SAME_TIME_MS = 1_000

interface Kept {
  model: SignalModel | null
  specs: Map<string, MarketSpec>
  quotes: Map<string, Quote>
  failed: { ts: number; why: string } | null
  /** The newest moment that the model was asked about. */
  now: number
}

const isNewer = (one: IndexTick, than: IndexTick | undefined): boolean =>
  than === undefined ||
  one.ts > than.ts ||
  (one.ts === than.ts && confirmedTs(one) > confirmedTs(than))

/** Odds of YES, or null for what is none. */
const oddsIn = (value: number | null | undefined): number | null =>
  typeof value === "number" && value >= 0 && value <= 1 ? value : null

/** Answers questions with the models of these packages. It never throws. */
export function packageModels(
  registry: Registry
): (ask: PackageAsk) => PackageSays {
  const kept = new Map<string, Kept>()
  /** The newest reading of each underlying, for a model that begins later. */
  const readings = new Map<string, LiveEventOf<"index">>()

  const begin = (type: ContractType, one: Kept, now: number): SignalModel => {
    // Its strategies are the bot's: a model is only asked for its odds.
    const model = type.createModel({ closes: [], learned: {}, events: [] }, [])
    model.push({ type: "hello", mode: "socket", now, lifetimeMs: Infinity })
    if (one.specs.size > 0)
      model.push({ type: "markets", markets: [...one.specs.values()] })
    if (one.quotes.size > 0)
      model.push({ type: "quotes", quotes: [...one.quotes.values()] })
    for (const event of readings.values()) model.push(event)
    return model
  }

  /** What is new in a question for a model, and what stays known of it for the next one. */
  const newsFor = (
    one: Kept,
    { spec, quote, now }: PackageAsk
  ): LiveEvent[] => {
    const news: LiveEvent[] = []
    const gone = [...one.specs.values()].filter(
      ({ closeTs }) => closeTs + TAIL_MS < now
    )
    for (const { ticker } of gone) {
      one.specs.delete(ticker)
      one.quotes.delete(ticker)
    }
    const before = JSON.stringify(one.specs.get(spec.ticker))
    if (gone.length > 0 || before !== JSON.stringify(spec)) {
      one.specs.set(spec.ticker, spec)
      news.push({ type: "markets", markets: [...one.specs.values()] })
    }
    if (quote && quote.ts >= (one.quotes.get(spec.ticker)?.ts ?? -Infinity)) {
      one.quotes.set(spec.ticker, quote)
      news.push({ type: "quotes", quotes: [quote] })
    }
    return news
  }

  const newReadings = ({ index }: PackageAsk): LiveEvent[] =>
    index.filter((event) => {
      const coin = underlyingOf(event)
      if (!isNewer(event.tick, readings.get(coin)?.tick)) return false
      readings.set(coin, event)
      return true
    })

  return (ask) => {
    const { spec } = ask
    const heard = newReadings(ask)
    // Every model hears every reading: only its package knows which underlying it is about.
    for (const one of kept.values()) {
      const { model } = one
      if (model)
        attempt(one, ask.now, () => {
          for (const event of heard) model.push(event)
        })
    }
    const type = registry.contractTypeOf(spec.ticker)
    if (type === null)
      return {
        problem: `No package on this server has the contracts of ${spec.seriesTicker}, so there are no odds for this strategy. Name the package that has them in CONTRACT_PACKAGES, or trade the strategy elsewhere.`,
      }
    const one: Kept = kept.get(type.id) ?? {
      ...{ model: null, failed: null, now: -Infinity },
      ...{ specs: new Map(), quotes: new Map() },
    }
    kept.set(type.id, one)
    // A model takes nothing from after the moment that it is asked about, and another thread may have brought that.
    const now =
      one.now - ask.now < SAME_TIME_MS ? Math.max(one.now, ask.now) : ask.now
    one.now = now
    const news = newsFor(one, ask)
    if (one.failed && Math.abs(now - one.failed.ts) < NEW_MODEL_MS)
      return { problem: one.failed.why }
    const says = attempt(one, now, () => {
      const model = one.model ?? begin(type, one, now)
      // A new one was told all that is known.
      if (one.model) for (const event of news) model.push(event)
      one.model = model
      const { contracts } = model.read(now).board
      const found = contracts.find((view) => view.spec.ticker === spec.ticker)
      return {
        modelVersion: type.modelVersion,
        model: oddsIn(found?.score.model),
        blended: oddsIn(found?.score.blended),
        ...(found?.why !== undefined && { why: found.why }),
      }
    })
    return says ?? { problem: one.failed?.why ?? "" }
  }
}

/** What `work` gives. Null when it throws: the model is given up then, and `failed` says why. */
function attempt<T>(one: Kept, now: number, work: () => T): T | null {
  try {
    const done = work()
    one.failed = null
    return done
  } catch (error) {
    one.model = null
    one.failed = {
      ts: now,
      why: `The model of the package failed: ${sentence(reasonOf(error))} The strategy buys nothing, and the model is tried again every minute.`,
    }
    return null
  }
}
