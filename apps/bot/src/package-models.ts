/**
 * What the process with the packages does with a question: it hands what the question says
 * to the model of that contract type, and reads the odds. One model for each contract type,
 * whoever asks, so that heavy work is done once for all bots of the process.
 *
 * Questions of several threads say nearly the same a moment apart. Only what a model has not
 * heard goes on to it. One that is made anew, because it failed or because its memory came
 * with readings from before it began, hears all of them from the start.
 */
import type { LiveEvent, MarketSpec, Quote } from "@ktrader/core"
import type { Registry } from "@ktrader/contracts/registry"
import type {
  ContractType,
  SignalModel,
} from "@ktrader/core/platform/contract-type"

import { reasonOf, sentence } from "./log"
import type { BringsMemory, MemoryNews } from "./package-memory"
import { underlyingOf } from "./package-odds"
import type { PackageAsk, PackageSays } from "./package-odds"
import { PackageReadings } from "./package-readings"
import type { IndexEvent } from "./package-readings"

/** A model that failed is made anew after this long. What it was fed may be what it fails on, so not at every question. */
export const NEW_MODEL_MS = 60_000
/** So long a model that lacks its memory waits before it asks for it again. */
export const WANTS_AGAIN_MS = 60_000
/** So long after a gap a model waits before it asks: Kalshi's charts have the newest minute only some seconds after it ended, and it asks once. */
export const GAP_SETTLES_MS = 10_000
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
  /** What a model is told to remember before all else. Undefined while nobody has brought anything. */
  memory: unknown
  /** When a memory was last asked for. */
  wantedTs: number
  /** When readings were last found missing that nobody here can hear any more: a live price brings the last hour and nothing from before. Null once they were asked for. */
  gapTs: number | null
  /** A memory was asked for and has not come. */
  isWaiting: boolean
  /**
   * The model has said a state of its own while it waited, so what it is brought for that is
   * older, unless it says that it was made from that state (`BringsMemory.stateTs`). It keeps
   * off one memory and no more: a state can be lost on its way, and then nothing is ever made
   * from it. Only while it waits: a `make` can take longer than a model takes to say its next
   * state, and such a model would never get what is made for it. And the state is never said
   * again when a memory is passed over: the keeper would save it over that memory, which can be
   * newer. A lost state costs one memory, until the next one is made.
   */
  hasNewer: boolean
  /** When it said its newest state. */
  saidTs: number
}

export interface PackageModels {
  /** Never throws. */
  answer: (ask: PackageAsk) => PackageSays
  /** Readings that came without a question. */
  hear: (index: readonly IndexEvent[], now: number) => void
  /** Takes in a memory. Without a contract type of that version it is left alone. */
  remember: (news: BringsMemory) => void
}

/** Odds of YES, or null for what is none. */
const oddsIn = (value: number | null | undefined): number | null =>
  typeof value === "number" && value >= 0 && value <= 1 ? value : null

/**
 * Answers questions with the models of these packages.
 *
 * @param tell Hears which memory is wanted and what is to be saved.
 */
export function packageModels(
  registry: Registry,
  tell: (news: MemoryNews) => void = () => undefined
): PackageModels {
  const kept = new Map<string, Kept>()
  const readings = new PackageReadings()
  /** When the last gap of each underlying was found. Only the reading after a gap shows it, and a model can begin later. */
  const gaps = new Map<string, number>()

  const keptOf = ({ id, underlyings = [] }: ContractType): Kept => {
    const gapTs = Math.max(...underlyings.map((n) => gaps.get(n) ?? -Infinity))
    const one: Kept = kept.get(id) ?? {
      ...{ model: null, failed: null, now: -Infinity },
      ...{ specs: new Map(), quotes: new Map() },
      ...{ memory: undefined, wantedTs: -Infinity },
      gapTs: gapTs === -Infinity ? null : gapTs,
      ...{ isWaiting: false, hasNewer: false, saidTs: -Infinity },
    }
    kept.set(id, one)
    return one
  }

  const begin = (type: ContractType, one: Kept, now: number): SignalModel => {
    // Its strategies are the bot's: a model is only asked for its odds.
    const model = type.createModel({ closes: [], learned: {}, events: [] }, [])
    if (one.memory !== undefined) model.remember?.(one.memory)
    model.push({ type: "hello", mode: "socket", now, lifetimeMs: Infinity })
    if (one.specs.size > 0)
      model.push({ type: "markets", markets: [...one.specs.values()] })
    if (one.quotes.size > 0)
      model.push({ type: "quotes", quotes: [...one.quotes.values()] })
    for (const event of readings.all()) model.push(event)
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

  /** Every model hears every reading: only its package knows which underlying it is about. */
  const hear: PackageModels["hear"] = (index, now) => {
    const found = new Set<string>()
    const news = index.filter((event) => {
      if (readings.isAfterGap(event)) found.add(underlyingOf(event))
      return readings.add(event)
    })
    for (const name of found) gaps.set(name, now)
    for (const [id, one] of kept) {
      const { underlyings = [] } = registry.contractType(id) ?? {}
      if (underlyings.some((name) => found.has(name))) one.gapTs = now
      const { model } = one
      if (model)
        attempt(one, now, () => {
          for (const event of news) model.push(event)
        })
    }
  }

  /**
   * Asks for the memory that a model lacks, and hands on what it has to save. After a gap it
   * asks again, because the readings in the gap come with the answer. Without them a model that
   * looks back on a day would have no odds until its next memory.
   */
  const exchange = (
    type: ContractType,
    one: Kept,
    model: SignalModel
  ): void => {
    const about = { contractTypeId: type.id, modelVersion: type.modelVersion }
    const isSettled =
      one.gapTs !== null && Math.abs(one.now - one.gapTs) >= GAP_SETTLES_MS
    if (
      model.remember &&
      (one.memory === undefined || isSettled) &&
      Math.abs(one.now - one.wantedTs) >= WANTS_AGAIN_MS
    ) {
      one.wantedTs = one.now
      // Once: what Kalshi does not have by now it never will.
      if (isSettled) one.gapTs = null
      one.isWaiting = true
      one.hasNewer = false
      tell({ kind: "wants", ...about })
    }
    const memory = model.toSave?.() ?? null
    if (memory === null) return
    one.memory = memory
    // One that comes unasked was made from what was saved before it, so it is newer.
    one.hasNewer = one.isWaiting
    // Two threads can ask at the same moment, and each question can bring a state.
    one.saidTs = Math.max(one.now, one.saidTs + 1)
    tell({ kind: "state", ...about, memory, saidTs: one.saidTs })
  }

  return {
    hear,
    remember(news) {
      const { contractTypeId, modelVersion, memory, readings: older } = news
      const type = registry.contractType(contractTypeId)
      if (type?.modelVersion !== modelVersion) return
      const one = keptOf(type)
      const { stateTs = -Infinity } = news
      // The readings that come with it count all the same.
      if (!one.hasNewer || stateTs >= one.saidTs) one.memory = memory
      one.isWaiting = false
      one.hasNewer = false
      const isNews = older.filter((event) => readings.add(event)).length > 0
      const { model } = one
      if (!model) {
        // What it failed on may have been the old memory.
        one.failed = null
      } else if (isNews) {
        // It would hear them after later ones. The next question makes one that hears all in order.
        one.model = null
      } else attempt(one, one.now, () => model.remember?.(one.memory))
    },
    answer(ask) {
      const { spec } = ask
      hear(ask.index, ask.now)
      const type = registry.contractTypeOf(spec.ticker)
      if (type === null)
        return {
          problem: `No package on this server has the contracts of ${spec.seriesTicker}, so there are no odds for this strategy. Name the package that has them in CONTRACT_PACKAGES, or trade the strategy elsewhere.`,
        }
      const one = keptOf(type)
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
        exchange(type, one, model)
        const found = contracts.find((view) => view.spec.ticker === spec.ticker)
        return {
          modelVersion: type.modelVersion,
          model: oddsIn(found?.score.model),
          blended: oddsIn(found?.score.blended),
          // A package is plain JavaScript, and the bot ends a process whose answer has another shape.
          ...(typeof found?.why === "string" && { why: found.why }),
        }
      })
      return says ?? { problem: one.failed?.why ?? "" }
    },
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
