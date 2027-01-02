/**
 * A contract type: one kind of Kalshi contract that ktrader follows, makes odds for and sells.
 *
 * Everything that is special about it is behind this interface, so that nothing else in
 * the code has to name a series. This repository has the sample, `sampleType` in
 * `packages/contracts/src/sample`. `docs/platform.md` plans ktrader's own, `btc-15m` and
 * `btc-hourly` first.
 *
 * Contract types make market work. It is done once and is the same for everybody, so
 * nothing in here knows an account, a balance or a position.
 */
import type { ContractView } from "../desk"
import type { EngineInputs } from "../live/engine"
import type { MarketKind, MarketSpec } from "../market"
import type { LiveEvent } from "../stream"
import type { MemoryMaker } from "./memory"
import type { SourceId } from "./rights"
import type { Signal } from "./signal"
import type { StrategyPackage } from "./strategy"

export interface ContractType {
  /** Lowercase words with hyphens, for example `btc-15m`. It is stored with every signal and grant, so it never changes. */
  id: string
  /** What a person reads. */
  name: string
  venue: "kalshi"
  /** The Kalshi series it covers. A series belongs to one contract type. */
  series: readonly string[]
  /** Everything its numbers are made from. Each one needs a right before the contract type can be sold. */
  sources: readonly SourceId[]
  /** Changes whenever the model would give other odds for the same inputs. */
  modelVersion: string
  /** Reads a market ticker. Null when it is not a contract of this type. */
  readTicker(ticker: string): TickerName | null
  /** The events whose contracts can matter now: trading, about to, or waiting for results. */
  events(now: number): EventWindow[]
  /**
   * Which contracts to follow.
   *
   * @param listed Everything known, whether or not it is worth following.
   * @param price The price that the contracts are about. Null while unknown.
   * @param before What the last call returned.
   */
  follow(
    listed: Iterable<MarketSpec>,
    price: number | null,
    now: number,
    before: Following
  ): Following
  /** One model for the contract type. All of its strategies read the same odds. */
  createModel(
    inputs: ModelInputs,
    strategies: readonly StrategyPackage[]
  ): SignalModel
  /**
   * The underlyings that its model hears and that are no coin, by their ids
   * (`UNDERLYING_CHARTS` in `packages/kalshi`). After a restart a model that remembers
   * gets the readings of these since its memory was made.
   */
  underlyings?: readonly string[]
  /** Makes what its model remembers. Left out: the model needs nothing, or makes it by itself (`SignalModel.toSave`). */
  memory?: MemoryMaker
}

/** What a market ticker says by itself. */
export interface TickerName {
  ticker: string
  eventTicker: string
  closeTs: number
  kind: MarketKind
}

export interface EventWindow {
  series: string
  eventTicker: string
  openTs: number
  closeTs: number
}

/** The contracts worth a subscription, and what the next choice has to remember. */
export interface Following {
  /** Soonest to close first. */
  markets: MarketSpec[]
  /** The price each event is centered on, by event ticker. */
  centers: ReadonlyMap<string, number>
  /** When each result was first seen, by ticker. */
  results: ReadonlyMap<string, number>
}

/** What a model needs beside the live stream. The engine's `settings` are left out: they belong to one person. */
export type ModelInputs = Omit<EngineInputs, "settings">

export interface SignalModel {
  /** Readings of an underlying come in the order of time, each of them and not the newest alone. One that was held up can come late. One that is missing stays missing. */
  push(event: LiveEvent): void
  /** Replaces what is given and keeps the rest. */
  update(inputs: Partial<ModelInputs>): void
  /** One board, and the signals of all strategies that came up since the last read. */
  read(now: number): { board: Board; signals: Signal[] }
  /**
   * For a model that knows more than it can hear, such as what was learned over weeks or the
   * minutes of the last day. Takes that in, in the package's own form, and as JSON can hold
   * it. Whoever runs the model calls it before the readings that came since the memory was
   * made, and again whenever there is a newer one. Some readings from before it can come too, so the
   * model goes by their times. Until then the model has no odds and says
   * why. It makes nothing heavy in here: a job does that before.
   */
  remember?(memory: unknown): void
  /** What `remember` of the same `modelVersion` takes, when it has changed since the last call and is worth saving. Null when there is nothing. */
  toSave?(): unknown
}

/** What the page of a contract type shows. The same for everybody. */
export interface Board {
  contractTypeId: string
  ts: number
  contracts: ContractView[]
  /** For the page component of this contract type, which knows what is in it. */
  detail: unknown
}
