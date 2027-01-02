/**
 * The runner of the variables for one registry, in a bot's thread: `LiveVariables`
 * (`live-variables.ts`) keeps one for each registry that a wanted model names.
 *
 * It holds a `createSeconds` and what that needs: the saved tallies of each series and index, which
 * are read before an asset is let in and again before the next day needs them. Only events of assets
 * that are let in reach it. It throws nothing: a runner that fails is dropped and made anew with the
 * next market, and `why` says what is in the way.
 *
 * The parts, in this order: `RunnerOptions` and the times, then `VariablesRunner` with `want`,
 * `hear`, `advance` (reads, admission, days), `why` and `latest`, and what fails.
 */
import type { DocumentStore } from "@ktrader/db"
import { DAY_MS, dayOf } from "@ktrader/core/variables/past"
import type { DayTally } from "@ktrader/core/variables/past"
import type { MarketEvent } from "@ktrader/core/variables/events"
import type { Registry } from "@ktrader/core/variables/registry"
import type {
  createSeconds,
  SecondRow,
  Seconds,
} from "@ktrader/core/variables/seconds"
import { closeOf } from "@ktrader/kalshi/tickers"
import {
  nameOfDay,
  readTallies,
  readTallySettings,
} from "@ktrader/live/variables/tallies"

import { reasonOf, sentence } from "./log"

const SECOND = 1_000
/** A store that failed, and a day that was not there, are asked for again after this long. */
export const RETRY_MS = 60_000
/** How long before a day is needed its tallies are read. */
export const LEAD_MS = 10 * 60_000

export interface RunnerOptions {
  registry: Registry
  store: DocumentStore
  create: typeof createSeconds
  /** A runner that failed, and a store that did. Whoever gives them keeps each to once an hour. */
  tell: (problem: string, now: number) => void
  tellStore: (problem: string, now: number) => void
}

/** The series of a ticker, as `seconds.ts` reads it. */
export const seriesOfTicker = (ticker: string): string =>
  ticker.split("-", 1)[0] ?? ticker

/** The tickers that an event is about. Null for one of all markets, and for a reading of an index. */
const tickersOf = (event: MarketEvent): readonly string[] | null => {
  if (event.type === "index") return null
  if (event.type === "gap" || event.type === "complete") return event.tickers
  return [event.type === "print" ? event.print.ticker : event.ticker]
}

/** The newest second that has ended before `now`. */
const lastSecond = (now: number): number =>
  Math.ceil(now / SECOND) * SECOND - SECOND

/** What was read of one asset's days for one day. */
interface Read {
  missing: string[]
}

export class VariablesRunner {
  private series = new Set<string>()
  private indexes = new Set<string>()
  /** Those whose events go in: wanted, and the tallies that today needs were all there. */
  private readonly live = new Set<string>()
  private seconds: Seconds | null = null
  /** Assets whose past the runner asked for before it was read, as of a leading index that nobody wanted. */
  private readonly blind = new Set<string>()
  /** Markets that the runner has heard of and not forgotten. */
  private readonly markets = new Set<string>()
  /** After a failure: the markets of before. The next other one starts a new runner. */
  private failed: { old: Set<string>; why: string } | null = null

  private readonly reads = new Map<string, Read>()
  private readonly tallies = new Map<string, Map<number, DayTally>>()
  private readonly pending = new Map<string, Promise<void>>()
  private readonly retryTs = new Map<string, number>()
  /** Why the newest read of an asset failed. */
  private readonly trouble = new Map<string, string>()

  /** The second and the day that the runner was at when it was last looked after. */
  private second = -Infinity
  private day = -Infinity
  /** A day that began without all its tallies. The runner keeps that past for the day, so it is made anew. */
  private short: number | null = null

  constructor(private readonly options: RunnerOptions) {}

  /** The day whose past the second that ends at `t` is read against, as `seconds.ts` works it out. */
  private dayOfSecond(t: number): number {
    return dayOf(t - 1 - this.options.registry.settings.pastAgeSeconds * SECOND)
  }

  private get leading(): readonly string[] {
    return this.options.registry.settings.leadingIndexes ?? []
  }

  /** Which series and indexes the wanted models read. What is no longer wanted is forgotten. */
  want(series: ReadonlySet<string>, indexes: ReadonlySet<string>): void {
    const { seconds } = this
    // A market that is not fed goes stale. Forgotten, it starts again as a new one if wanted again.
    // Seen at 0: nothing is worked out by it, whenever this is called.
    const end = (ticker: string): void => {
      seconds?.hear({ type: "end", ticker, seenTs: 0 })
    }
    for (const ticker of this.markets) {
      if (series.has(seriesOfTicker(ticker))) continue
      end(ticker)
      this.markets.delete(ticker)
    }
    for (const index of this.indexes)
      if (!indexes.has(index) && !this.leading.includes(index)) end(index)
    for (const asset of this.live)
      if (!series.has(asset) && !indexes.has(asset)) this.live.delete(asset)
    this.series = new Set(series)
    this.indexes = new Set(indexes)
    // The next look lets the new ones in.
    this.second = -Infinity
  }

  hear(event: MarketEvent): void {
    try {
      const tickers = tickersOf(event)
      if (this.failed && !this.startsAnew(tickers)) return
      this.advance(event.seenTs)
      const { seconds } = this
      if (!seconds) return
      if (event.type === "index") {
        const { index } = event
        if (this.live.has(index) || this.leading.includes(index))
          seconds.hear(event)
        return
      }
      // A gap of the facts will come here as every other gap does, once `gap` takes that stream.
      const ours = tickers?.filter((one) => this.live.has(seriesOfTicker(one)))
      if (ours?.length === 0) return
      seconds.hear(
        (event.type === "gap" || event.type === "complete") && ours
          ? { ...event, tickers: ours }
          : event
      )
      for (const ticker of ours ?? []) {
        if (event.type === "end") this.markets.delete(ticker)
        else if (!this.markets.has(ticker)) this.add(ticker, event.seenTs)
      }
    } catch (error) {
      this.fail(reasonOf(error), event.seenTs)
    }
  }

  private add(ticker: string, now: number): void {
    for (const old of this.markets)
      if ((closeOf(old) ?? Infinity) < now) this.markets.delete(old)
    this.markets.add(ticker)
  }

  /** A failed runner waits for a market that it had not heard of. */
  private startsAnew(tickers: readonly string[] | null): boolean {
    const isNew = tickers?.some(
      (one) =>
        this.series.has(seriesOfTicker(one)) && !this.failed?.old.has(one)
    )
    if (!isNew) return false
    this.failed = null
    this.second = -Infinity
    return true
  }

  advance(now: number): void {
    try {
      if (lastSecond(now) !== this.second) this.lookAfter(now)
      this.seconds?.advance(now)
    } catch (error) {
      this.fail(reasonOf(error), now)
    }
  }

  /** Once a second: the tallies that are due, who is let in, and a day that began. */
  private lookAfter(now: number): void {
    this.second = lastSecond(now)
    const day = this.dayOfSecond(this.second)
    const next = this.dayOfSecond(lastSecond(now + LEAD_MS))
    const assets = [...this.series, ...this.indexes]
    for (const asset of assets)
      for (const one of new Set([day, next])) this.read(asset, one, now)

    const lacks = (asset: string): boolean => !this.isWhole(asset, day)
    const isShort = [...this.live].some(lacks)
    if (this.seconds && day !== this.day && isShort) this.short = day
    this.day = day
    if (this.short !== null && !isShort) this.drop()

    if (this.failed) return
    const ready = assets.filter((asset) => !lacks(asset))
    // It keeps that past for the day, so it is made anew before the asset is let in.
    const wasBlind = (asset: string): boolean =>
      !this.live.has(asset) && this.blind.has(asset)
    if (ready.some(wasBlind)) this.drop()
    for (const asset of ready) this.live.add(asset)
    if (this.live.size === 0 || this.seconds) return
    // Here `SecondsOptions.only` will name the columns that the wanted models read: today every
    // column of the registry is worked out, and a registry with fewer would have another id.
    // The tallies that the runner counts of its own days, which nobody here reads, go with it.
    this.seconds = this.options.create({
      registry: this.options.registry,
      closeOf,
      tallies: (asset) => {
        if (!this.isWhole(asset, this.day)) this.blind.add(asset)
        return [...(this.tallies.get(asset)?.values() ?? [])]
      },
    })
    this.seconds.advance(now)
  }

  private isWhole(asset: string, day: number): boolean {
    return this.reads.get(`${asset} ${day}`)?.missing.length === 0
  }

  private read(asset: string, day: number, now: number): void {
    const key = `${asset} ${day}`
    if (this.isWhole(asset, day) || this.pending.has(key)) return
    if (now < (this.retryTs.get(key) ?? -Infinity)) return
    this.retryTs.set(key, now + RETRY_MS)
    const done = this.load(asset, day)
      .then((problem) => {
        if (problem === null) this.trouble.delete(asset)
        else this.trouble.set(asset, problem)
        // Looked after again at once.
        this.second = -Infinity
      })
      .catch((error: unknown) => {
        const problem = `The tallies of ${asset} cannot be read. ${sentence(reasonOf(error))}`
        this.trouble.set(asset, problem)
        this.options.tellStore(problem, now)
      })
      .finally(() => this.pending.delete(key))
    this.pending.set(key, done)
  }

  /** Says why nothing was read. Null when the days were looked for. */
  private async load(asset: string, day: number): Promise<string | null> {
    const { store, registry } = this.options
    const settings = await readTallySettings(store)
    const tallied = settings?.assets.find((one) => one.asset === asset)
    if (!tallied)
      return `No tallies are made for ${asset}: variables/settings.json does not name it.`
    const { pastAgeSeconds, pastDays } = registry.settings
    const { tallies, missing } = await readTallies(
      store,
      registry,
      tallied,
      day * DAY_MS + pastAgeSeconds * SECOND
    )
    // Here tallies that come late will be handed to the runner, once it takes them. Until then
    // a runner that began a day without them is made anew.
    const known = this.tallies.get(asset) ?? new Map<number, DayTally>()
    for (const tally of tallies) known.set(tally.day, tally)
    for (const old of known.keys())
      if (old < day - pastDays - 1) known.delete(old)
    this.tallies.set(asset, known)
    this.reads.set(`${asset} ${day}`, { missing })
    return null
  }

  /** Resolves when no read is under way. */
  async settled(): Promise<void> {
    await Promise.all(this.pending.values())
  }

  /** Why a market of this series has no numbers here, at the moment of the last `advance`. */
  why(series: string, index: string | null): string | null {
    const day = this.dayOfSecond(this.second)
    const needed = [series, ...(index === null ? [] : [index])]
    // A past that the runner kept short concerns every number of it.
    const assets =
      this.short === null ? needed : [...new Set([...needed, ...this.live])]
    for (const asset of assets) {
      const read = this.reads.get(`${asset} ${day}`)
      if (read && read.missing.length > 0)
        return `The tallies of ${asset} are not there for ${read.missing.join(", ")}.`
      if (!read)
        return (
          this.trouble.get(asset) ??
          `The tallies of ${asset} for ${nameOfDay(day)} are still being read.`
        )
    }
    if (this.failed)
      return `The variables failed and start again with the next market. ${this.failed.why}`
    if (this.short !== null) return "The variables are being started again."
    return this.seconds ? null : "The variables are being started."
  }

  get columns(): Seconds["columns"] | null {
    return this.seconds?.columns ?? null
  }

  /** The newest row of a market or an index. Null while there is none. */
  latest(of: string): SecondRow | null {
    const row = this.seconds?.latest(of)
    return row && row.ts > 0 ? row : null
  }

  private drop(): void {
    this.seconds = null
    this.short = null
    this.live.clear()
    this.blind.clear()
    this.markets.clear()
  }

  /** Drops the runner. Nothing of it can be trusted after an error. */
  fail(why: string, now: number): void {
    const old = new Set(this.markets)
    this.drop()
    // A clock that went back would otherwise put the next read off by as much.
    this.retryTs.clear()
    this.failed = { old, why: sentence(why) }
    this.options.tell(this.failed.why, now)
  }
}
