/**
 * A model's odds, worked out live in a bot's thread. Nothing of it exists until a model is wanted.
 *
 * Whoever wires it
 * - calls `want` when a rule names a model for a series, and `drop` when no longer,
 * - gives `hear` every event of `onMarketEvent`, in the order of arrival,
 * - calls `oddsOf` at a look, with the look's own time, and `stop` at the end.
 * `hear`, `advance` and `oddsOf` never throw. The runner of each registry, its tallies and what
 * happens when it fails are in `live-variables-runner.ts`.
 *
 * The parts, in this order: what `oddsOf` answers, `ModelEntry` (the document of a model), then
 * `LiveVariables`: `want`, `drop`, reading a model, `hear`, `advance`, `oddsOf`.
 */
import type { MarketEvent } from "@ktrader/core/variables/events"
import type { VariableModel } from "@ktrader/core/models/model"
import { score } from "@ktrader/core/models/score"
import type { Missing, ScoreRows } from "@ktrader/core/models/score"
import type { Price } from "@ktrader/core/units"
import { createRegistry } from "@ktrader/core/variables/registry"
import { createSeconds } from "@ktrader/core/variables/seconds"
import type { SecondRow, Seconds } from "@ktrader/core/variables/seconds"
import type { DocumentStore } from "@ktrader/db"
import { readModelFile } from "@ktrader/db/model-files"
import type { Timers } from "@ktrader/kalshi/connection"

import { inputNews } from "./inputs"
import {
  RETRY_MS,
  seriesOfTicker,
  VariablesRunner,
} from "./live-variables-runner"
import { reasonOf, sentence } from "./log"
import type { Log } from "./log"

/** The variables want `advance` this often, or a quiet second comes late. */
export const ADVANCE_MS = 250
/** A clock that went back further than this cannot be followed: finished seconds are not made again. */
export const SET_BACK_MS = 2_000

/** What a decision rested on, to be kept with it. */
export interface Reading {
  /** The hash of the model. */
  model: string
  /** The end of the newest second of the market that was read. Null without one. */
  marketSecond: number | null
  /** The same of the index. */
  indexSecond: number | null
  /** For a column as the base, its log-odds. Else our own odds as they were given. */
  base: number | null
  /** The numbers read, before centre and scale, in the order of the model's inputs. */
  inputs: (number | null)[]
  odds: Price | null
}

export type LiveOdds =
  | { odds: Price; problem: null; missing: null; reading: Reading }
  | {
      odds: null
      /** Why, in words for the log. */
      problem: string
      /** What `score` lacked. Null when there was nothing to score. */
      missing: Missing | null
      reading: Reading | null
    }

interface ModelEntry {
  /** The series that want it, each with its index and how often. */
  uses: Map<string, { index: string | null; count: number }>
  model: VariableModel | null
  problem: string
  /** When to read again. Infinity: never, the answer stands. */
  retryTs: number
  reading: Promise<void> | null
}

export interface LiveVariablesOptions {
  store: DocumentStore
  /** The bot's clock: the one that dates `seenTs`. */
  now: () => number
  timers: Timers
  log: Log
  create?: typeof createSeconds
}

export class LiveVariables {
  private readonly models = new Map<string, ModelEntry>()
  /** By `Registry.id`. */
  private readonly runners = new Map<string, VariablesRunner>()
  /** How many `want` are not dropped. Zero: nothing here does anything. */
  private wanted = 0
  private stopTimer: (() => void) | null = null
  private latestTs = -Infinity
  /** Each says a trouble at most once an hour, and neither keeps the other one quiet. */
  private readonly tellFailure: ReturnType<typeof inputNews>
  private readonly tellStore: ReturnType<typeof inputNews>

  constructor(private readonly options: LiveVariablesOptions) {
    this.tellFailure = inputNews(options.log, "The variables")
    this.tellStore = inputNews(options.log, "What the variables read")
  }

  /**
   * Null when it is wanted now. Else why not, in words: then nothing changed, and there is nothing
   * to drop. One model and series read one index.
   */
  want(hash: string, series: string, index: string | null): string | null {
    const known = this.models.get(hash)?.uses.get(series)
    if (known && known.index !== index)
      return `Model ${hash} is wanted for ${series} with the index ${known.index ?? "none"} already: drop that before ${index ?? "none"}.`
    let entry = this.models.get(hash)
    if (!entry) {
      entry = {
        uses: new Map(),
        model: null,
        problem: "The model is still being read.",
        retryTs: -Infinity,
        reading: null,
      }
      this.models.set(hash, entry)
    }
    const use = entry.uses.get(series)
    entry.uses.set(series, { index, count: (use?.count ?? 0) + 1 })
    this.wanted += 1
    this.stopTimer ??= this.options.timers.every(ADVANCE_MS, () => {
      this.advance(this.options.now())
    })
    this.read(hash, entry, this.options.now())
    this.share()
    return null
  }

  drop(hash: string, series: string): void {
    const entry = this.models.get(hash)
    const use = entry?.uses.get(series)
    if (!entry || !use) return
    this.wanted -= 1
    if ((use.count -= 1) > 0) return
    entry.uses.delete(series)
    if (entry.uses.size === 0) this.models.delete(hash)
    this.share()
    if (this.wanted > 0) return
    this.stopTimer?.()
    this.stopTimer = null
    this.latestTs = -Infinity
  }

  /** Drops all that is wanted. */
  stop(): void {
    for (const [hash, { uses }] of this.models)
      for (const [series, { count }] of uses)
        for (let i = 0; i < count; i++) this.drop(hash, series)
  }

  /** Which of our own odds `oddsOf` has to be given. Null for a column as the base, and while unread. */
  pricingOf(hash: string): "fixed" | "nightly" | null {
    const base = this.models.get(hash)?.model?.base
    return base && "pricing" in base ? base.pricing : null
  }

  /** Resolves when nothing is being read from the store. */
  async settled(): Promise<void> {
    await Promise.all(
      [...this.models.values()].flatMap((one) => one.reading ?? [])
    )
    await Promise.all([...this.runners.values()].map((one) => one.settled()))
  }

  /** One runner for each registry of the models that are read, with all that they want of it. */
  private share(): void {
    const needed = new Map<
      string,
      { model: VariableModel; series: Set<string>; indexes: Set<string> }
    >()
    for (const { model, uses } of this.models.values()) {
      const use = model && uses.get(model.asset)
      // A model for another series than its own is scored nowhere, so nothing is kept for it.
      if (!model || !use) continue
      let one = needed.get(model.registry.id)
      if (!one) {
        one = { model, series: new Set(), indexes: new Set() }
        needed.set(model.registry.id, one)
      }
      one.series.add(model.asset)
      if (use.index !== null) one.indexes.add(use.index)
    }
    for (const id of this.runners.keys())
      if (!needed.has(id)) this.runners.delete(id)
    for (const [id, { model, series, indexes }] of needed) {
      let runner = this.runners.get(id)
      if (!runner) {
        const { variables, columns } = model.registry
        runner = new VariablesRunner({
          registry: createRegistry(variables, columns),
          store: this.options.store,
          create: this.options.create ?? createSeconds,
          tell: this.tellFailure,
          tellStore: this.tellStore,
        })
        this.runners.set(id, runner)
      }
      runner.want(series, indexes)
    }
  }

  private read(hash: string, entry: ModelEntry, now: number): void {
    if (entry.model || entry.reading || now < entry.retryTs) return
    entry.retryTs = Infinity
    entry.reading = readModelFile(this.options.store, hash)
      .then((found) => {
        if (!found.ok) {
          entry.problem = found.message
          // One that is not there may be saved, and a damaged one brought back.
          if (found.problem !== "unreadable") entry.retryTs = now + RETRY_MS
          return
        }
        entry.model = found.model
        if (this.models.get(hash) === entry) this.share()
      })
      .catch((error: unknown) => {
        entry.problem = `The model ${hash} cannot be read from the store. ${sentence(reasonOf(error))}`
        entry.retryTs = now + RETRY_MS
        this.tellStore(entry.problem, now)
      })
      .finally(() => {
        entry.reading = null
      })
  }

  hear(event: MarketEvent): void {
    if (this.wanted === 0) return
    this.follow(event.seenTs)
    for (const runner of this.runners.values()) runner.hear(event)
  }

  advance(now: number): void {
    if (this.wanted === 0) return
    this.follow(now)
    for (const [hash, entry] of this.models) this.read(hash, entry, now)
    for (const runner of this.runners.values()) runner.advance(now)
  }

  private follow(now: number): void {
    if (now < this.latestTs - SET_BACK_MS) {
      for (const runner of this.runners.values()) runner.setBack(now)
      for (const entry of this.models.values())
        if (entry.retryTs !== Infinity) entry.retryTs = -Infinity
      this.latestTs = now
    }
    this.latestTs = Math.max(this.latestTs, now)
  }

  /**
   * The odds of YES of one market by one model, from the newest second that ended before `now`.
   * `pricing` is our own probability of YES, as `pricingOf` names it, and null without one.
   */
  oddsOf(
    hash: string,
    ticker: string,
    now: number,
    pricing: number | null
  ): LiveOdds {
    const none = (problem: string): LiveOdds => ({
      odds: null,
      problem,
      missing: null,
      reading: null,
    })
    // A look is no news of the clock: only `advance` and `hear` may tell that it was set back.
    if (now >= this.latestTs) this.advance(now)
    else if (now < this.latestTs - SET_BACK_MS)
      return none("The look is older than what was heard since.")
    const entry = this.models.get(hash)
    const series = seriesOfTicker(ticker)
    const use = entry?.uses.get(series)
    if (!entry || !use) return none(`Nobody wants model ${hash} for ${series}.`)
    const { model } = entry
    if (!model) return none(entry.problem)
    if (model.asset !== series)
      return none(`The model was fitted on ${model.asset}, not on ${series}.`)
    const runner = this.runners.get(model.registry.id)
    if (!runner) return none("The variables are being started.")
    const why = runner.why(series, use.index)
    if (why !== null) return none(why)
    const { columns } = runner
    if (!columns) return none("The variables are being started.")
    // A row of a second that has not ended by this look is one that a study would not have seen.
    const before = (row: SecondRow | null): SecondRow | null =>
      row && row.ts < now ? row : null
    try {
      const rows = {
        ticker,
        registry: model.registry.id,
        columns,
        market: before(runner.latest(ticker)),
        index: use.index === null ? null : before(runner.latest(use.index)),
      }
      const read = [
        ...("column" in model.base
          ? [{ column: model.base.column, of: "market" as const }]
          : []),
        ...model.form.inputs,
      ]
      const unheard = runner.unheard(read, ticker, use.index, rows)
      return unheard === null
        ? answer(hash, model, pricing, rows)
        : none(unheard)
    } catch (error) {
      runner.fail(reasonOf(error), now)
      return none(sentence(reasonOf(error)))
    }
  }
}

function answer(
  hash: string,
  model: VariableModel,
  pricing: number | null,
  rows: ScoreRows & { market: SecondRow | null; index: SecondRow | null }
): LiveOdds {
  const numberOf = (
    column: string,
    of: "market" | "index",
    part: "raw" | "value"
  ): number | null => {
    const columns: Seconds["columns"] = rows.columns
    return rows[of]?.[part][columns[of].indexOf(column)] ?? null
  }
  const scored = score(model, pricing, rows)
  const reading: Reading = {
    model: hash,
    marketSecond: rows.market?.ts ?? null,
    indexSecond: rows.index?.ts ?? null,
    // Once the book has a price of its own it is a column like any other, and nothing here changes.
    base:
      "column" in model.base
        ? numberOf(model.base.column, "market", "raw")
        : pricing,
    inputs: model.form.inputs.map(({ column, of, part }) =>
      numberOf(column, of, part)
    ),
    odds: scored.odds,
  }
  if (scored.odds !== null)
    return { odds: scored.odds, problem: null, missing: null, reading }
  const { missing } = scored
  const what =
    typeof missing === "string" ? missing : `${missing.column} (${missing.of})`
  return { odds: null, problem: `No number for ${what}.`, missing, reading }
}
