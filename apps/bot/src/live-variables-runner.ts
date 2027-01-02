/**
 * The runner of the variables for one registry, in a bot's thread: `LiveVariables`
 * (`live-variables.ts`) keeps one for each registry that a wanted model names.
 *
 * It holds a `createSeconds` and what that needs: the saved tallies of each series and index, which
 * are read before an asset is let in and again before the next day needs them. Only events of assets
 * that are let in reach it, leading indexes among them, wanted or not. An asset whose day lacks a
 * tally is left out before the runner asks for its past, so that it comes back without a new runner:
 * a runner keeps the past that it asked for all day. It throws nothing: a runner that fails is
 * dropped and made anew with the next market, and `why` says what is in the way.
 *
 * The parts, in this order: `RunnerOptions` and the times, then `VariablesRunner` with `want`,
 * `hear`, `advance` (reads, admission, days), `why`, `unheard` and `latest`, and what fails.
 */
import type { DocumentStore } from "@ktrader/db"
import { DAY_MS, dayOf } from "@ktrader/core/variables/past"
import type { DayTally } from "@ktrader/core/variables/past"
import type { MarketEvent, MarketFacts } from "@ktrader/core/variables/events"
import { columnOf } from "@ktrader/core/variables/registry"
import type { Registry, Variable } from "@ktrader/core/variables/registry"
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

import { unheardProblem } from "./live-variables-warmup"
import type { Heard } from "./live-variables-warmup"
import { reasonOf, sentence } from "./log"

const SECOND = 1_000
/** A store that failed, and a day that was not there, are asked for again after this long. */
export const RETRY_MS = 60_000
/** How long before a day is needed its tallies are read. */
export const LEAD_MS = 10 * 60_000
/** So many tickers of failed runners are remembered, the oldest dropped first. */
const MOST_FAILED = 1_000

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
  /**
   * Those whose events go in, each since when: the tallies that today needs were all there. An index
   * starts again after readings that a broken connection lost.
   */
  private readonly live = new Map<string, number>()
  private seconds: Seconds | null = null
  /** Markets that the runner has heard of and not forgotten, each with its newest facts. */
  private readonly markets = new Map<string, MarketFacts | null>()
  /** Since when it was told that the trades of all markets are complete. */
  private allSince = Infinity
  /** The time of the newest reading of each index, and whether a connection told a gap since. */
  private readonly readings = new Map<
    string,
    { ts: number; isBroken: boolean }
  >()
  /** Why it failed. The next market that no failed runner had starts a new one. */
  private failed: string | null = null
  /** The markets of failed runners, over all their failures. */
  private readonly old = new Set<string>()
  /** Markets with an event that the runner threw at: none of theirs goes in again. */
  private readonly bad = new Set<string>()

  private readonly reads = new Map<string, Read>()
  private readonly tallies = new Map<string, Map<number, DayTally>>()
  private readonly pending = new Map<string, Promise<void>>()
  private readonly retryTs = new Map<string, number>()
  /** Why the newest read of an asset failed. */
  private readonly trouble = new Map<string, string>()

  /** The second that the runner was at when it was last looked after, and the day of its past. */
  private second = -Infinity
  private day = -Infinity

  private readonly variables: ReadonlyMap<string, Variable>

  constructor(private readonly options: RunnerOptions) {
    this.variables = new Map(
      options.registry.variables.map((one) => [columnOf(one), one])
    )
  }

  /** The day whose past the second that ends at `t` is read against, as `seconds.ts` works it out. */
  private dayOfSecond(t: number): number {
    return dayOf(t - 1 - this.options.registry.settings.pastAgeSeconds * SECOND)
  }

  private get leading(): readonly string[] {
    return this.options.registry.settings.leadingIndexes ?? []
  }

  /** Which series and indexes the wanted models read. What is no longer wanted is forgotten. */
  want(series: ReadonlySet<string>, indexes: ReadonlySet<string>): void {
    for (const asset of [...this.live.keys()])
      if (![series, indexes, new Set(this.leading)].some((s) => s.has(asset)))
        this.leaveOut(asset)
    this.series = new Set(series)
    this.indexes = new Set(indexes)
    // The next look lets the new ones in.
    this.second = -Infinity
  }

  /**
   * Takes none of an asset's events any more, and forgets its markets and its index: one that is not
   * fed goes stale, and starts again as a new one if it comes back. Without a leading index the
   * others only lack the numbers that are read against it.
   */
  private leaveOut(asset: string): void {
    // Seen at 0: nothing is worked out by it, whenever this is called.
    const end = (ticker: string): void => {
      this.seconds?.hear({ type: "end", ticker, seenTs: 0 })
    }
    for (const ticker of this.markets.keys()) {
      if (seriesOfTicker(ticker) !== asset) continue
      end(ticker)
      this.markets.delete(ticker)
    }
    if (this.indexes.has(asset) || this.leading.includes(asset)) end(asset)
    this.live.delete(asset)
    this.readings.delete(asset)
  }

  hear(event: MarketEvent): void {
    const tickers = tickersOf(event)
    try {
      if (this.failed !== null && !this.startsAnew(tickers)) return
      this.advance(event.seenTs)
      const { seconds } = this
      if (!seconds) return
      if (event.type === "index") {
        if (!this.live.has(event.index)) return
        this.noteReading(event)
        seconds.hear(event)
        return
      }
      if (event.type === "gap" && event.stream !== "facts")
        for (const reading of this.readings.values()) reading.isBroken = true
      const ours = tickers?.filter(
        (one) => this.live.has(seriesOfTicker(one)) && !this.bad.has(one)
      )
      if (ours?.length === 0) return
      // Noted before the runner hears it: one that it throws at is among those of the failed runner.
      for (const ticker of ours ?? [])
        if (!this.markets.has(ticker)) this.add(ticker, event.seenTs)
      seconds.hear(
        (event.type === "gap" || event.type === "complete") && ours
          ? { ...event, tickers: ours }
          : event
      )
      this.note(event, ours ?? null)
    } catch (error) {
      const [only, ...more] = tickers ?? []
      if (only !== undefined && more.length === 0) this.bad.add(only)
      this.fail(reasonOf(error), event.seenTs)
    }
  }

  /** What the runner has to remember of an event that went in. */
  private note(event: MarketEvent, ours: readonly string[] | null): void {
    if (ours === null) {
      if (event.type === "complete")
        this.allSince = Math.min(this.allSince, event.seenTs)
      if (event.type === "gap" && event.stream === "trades")
        this.allSince = Infinity
    } else if (event.type === "end") this.markets.delete(event.ticker)
    else if (event.type === "facts") this.markets.set(event.ticker, event.facts)
  }

  /**
   * No event tells that readings of an index were lost. Where some are missing after a gap of the
   * markets, which come over the same connection, the index counts as heard only from here on. Where
   * some are missing and no gap was told, the source lacks them, and the table does too. A break of
   * the index channel alone passes for that. An index may be let in while the connection is down, so
   * it counts from its first reading.
   */
  private noteReading({
    index,
    ts,
    seenTs,
  }: Extract<MarketEvent, { type: "index" }>): void {
    const last = this.readings.get(index)
    if (last && ts <= last.ts) return
    if (!last || (last.isBroken && ts - last.ts > SECOND))
      this.live.set(index, seenTs)
    this.readings.set(index, { ts, isBroken: false })
  }

  /** Since when an index was heard without a hole, for a row of the second that ends at `ts`. */
  private heardSince(index: string, ts: number): number | undefined {
    const last = this.readings.get(index)
    const readTs = ts - this.options.registry.settings.ageSeconds.index * SECOND
    // A reading is due by then that the broken connection may have lost.
    if (last?.isBroken && readTs - last.ts >= SECOND) return undefined
    return this.live.get(index)
  }

  private add(ticker: string, now: number): void {
    for (const old of this.markets.keys())
      if ((closeOf(old) ?? Infinity) < now) this.markets.delete(old)
    this.markets.set(ticker, null)
    const since = this.live.get(seriesOfTicker(ticker)) ?? -Infinity
    if (this.allSince >= since) return
    // The runner would take the trades of this market for complete since the connection was, but
    // those of its series went in only from `since` on.
    const tickers = [ticker]
    this.seconds?.hear({ type: "gap", stream: "trades", tickers, seenTs: now })
    this.seconds?.hear({ type: "complete", tickers, seenTs: since })
  }

  /** A failed runner waits for a market that no failed one had. */
  private startsAnew(tickers: readonly string[] | null): boolean {
    const isNew = tickers?.some(
      (one) =>
        this.series.has(seriesOfTicker(one)) &&
        !this.old.has(one) &&
        !this.bad.has(one)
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
    this.day = this.dayOfSecond(this.second)
    const { day } = this
    const next = this.dayOfSecond(lastSecond(now + LEAD_MS))
    const assets = new Set([...this.series, ...this.indexes, ...this.leading])
    for (const asset of assets)
      for (const one of new Set([day, next])) this.read(asset, one, now)

    for (const asset of [...this.live.keys()])
      if (!this.isWhole(asset, day)) this.leaveOut(asset)
    if (this.failed !== null) return
    for (const asset of assets)
      if (this.isWhole(asset, day) && !this.live.has(asset))
        this.live.set(asset, now)
    if (this.live.size === 0 || this.seconds) return
    // Here `SecondsOptions.only` will name the columns that the wanted models read: today every
    // column of the registry is worked out, and a registry with fewer would have another id.
    // The tallies that the runner counts of its own days, which nobody here reads, go with it.
    this.seconds = this.options.create({
      registry: this.options.registry,
      closeOf,
      tallies: (asset) => [...(this.tallies.get(asset)?.values() ?? [])],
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
    for (const asset of [series, ...(index === null ? [] : [index])]) {
      const read = this.reads.get(`${asset} ${day}`)
      if (read && read.missing.length > 0)
        return `The tallies of ${asset} are not there for ${read.missing.join(", ")}.`
      if (!read)
        return (
          this.trouble.get(asset) ??
          `The tallies of ${asset} for ${nameOfDay(day)} are still being read.`
        )
    }
    if (this.failed !== null)
      return `The variables failed and start again with the next market. ${this.failed}`
    return this.seconds ? null : "The variables are being started."
  }

  /** Why an index has not been heard for as long as these columns read it. Null when it has. */
  unheard(
    columns: Parameters<typeof unheardProblem>[0],
    ticker: string,
    index: string | null,
    rows: Heard["rows"]
  ): string | null {
    return unheardProblem(columns, {
      settings: this.options.registry.settings,
      variables: this.variables,
      since: (id, ts) => this.heardSince(id, ts),
      facts: this.markets.get(ticker) ?? null,
      index,
      rows,
    })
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
    this.live.clear()
    this.markets.clear()
    this.readings.clear()
    this.allSince = Infinity
  }

  /** The clock went back: what waits for a time is asked for at once, and the runner starts anew. */
  setBack(now: number): void {
    this.retryTs.clear()
    this.fail("The clock was set back.", now)
  }

  /** Drops the runner. Nothing of it can be trusted after an error. */
  fail(why: string, now: number): void {
    for (const ticker of this.markets.keys()) this.old.add(ticker)
    for (const tickers of [this.old, this.bad])
      for (const ticker of tickers)
        if (tickers.size > MOST_FAILED || (closeOf(ticker) ?? Infinity) < now)
          tickers.delete(ticker)
    this.drop()
    this.failed = sentence(why)
    this.options.tell(this.failed, now)
  }
}
