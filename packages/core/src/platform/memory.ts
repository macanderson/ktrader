/**
 * How a package makes what its model remembers (`SignalModel.remember`), when that takes
 * weeks of the past or seconds of work. The program that runs the model calls `make` in a
 * process that neither trades nor gives odds, hands it the past that it asks for, and keeps
 * what it gives. Nothing in here knows what a memory is: only the package does.
 *
 * The rules of models hold here too: no clock, no random source, no request of its own.
 */
import type { MarketSpec } from "../market"
import type { LiveEventOf } from "../stream"
import type { Price } from "../units"

/** `ContractType.memory` */
export interface MemoryMaker {
  /**
   * Makes the memory as it has to be at `now`, from the last one and what came since.
   * Called at the start, at every `nextTs`, and after any pause: it can be days behind, or
   * have nothing. The same past has to give the same memory, whether it is taken in one
   * go or day by day. When it throws, the last memory stays and it is called again.
   *
   * @param before What it gave last, read back from JSON. When the model handed back a memory of its own since then (`SignalModel.toSave`), `memory` is that one. Null: nothing was ever kept for this `modelVersion`.
   */
  make(
    before: MadeMemory | null,
    past: PastSource,
    now: number
  ): Promise<MadeMemory>
}

export interface MadeMemory {
  /** What `SignalModel.remember` of the same `modelVersion` takes, as JSON can hold it. Null while there is none. */
  memory: unknown
  /** What only the next `make` needs, such as weeks of minutes. No model gets it. */
  kept: unknown
  /** What the model needs of its underlyings from after this moment is not in the memory, so whoever missed it has to hear it. */
  sinceTs: number
  /** When a newer memory can be made. Soon, when something that has to come is still missing. */
  nextTs: number
  /** What is missing, in words for the owner. Null when nothing is. */
  problem: string | null
}

/** The value of a minute of an underlying: that of its last second. */
export interface MinuteValue {
  /** The end of the minute. */
  ts: number
  value: number
}

/** A contract that is over. */
export interface PastContract {
  /** With its result. */
  spec: MarketSpec
  /** The best prices of YES at the end of each minute, oldest first. Null: nobody was there. */
  minutes: readonly { ts: number; bid: Price | null; ask: Price | null }[]
}

/** The past, for whoever makes a memory. Nothing in it is from after the moment of the `make`. What fails throws. */
export interface PastSource {
  /**
   * The minutes of an underlying that ended after `from` and at `to` at the latest, oldest
   * first. One that nobody has is left out and never filled in.
   */
  minutes(
    underlying: string,
    from: number,
    to: number
  ): Promise<readonly MinuteValue[]>
  /**
   * The contracts of a series that closed after `from` and at `to` at the latest, first to
   * close first. One without a result yet is left out, so ask for it again.
   */
  contracts(
    series: string,
    from: number,
    to: number
  ): Promise<readonly PastContract[]>
}

/** The same, for the program that keeps the memory: `memory-source.ts` of `packages/live`. */
export interface MemorySource extends PastSource {
  /** What a model would have heard of an underlying after `from`, up to now, oldest first: every second of the last two hours, and before that the last one of each minute. Nothing for an underlying whose past is not saved. */
  readings(
    underlying: string,
    from: number
  ): Promise<readonly LiveEventOf<"index">[]>
}
