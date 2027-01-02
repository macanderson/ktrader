/**
 * What a model of a package knows and cannot hear (`SignalModel.remember`), on its way to
 * the process with the packages and back. That process reaches no store, so somebody in
 * another one brings the memory and saves the state:
 *
 * 1. A model that can remember begins, and the process says that it `wants` its memory. It says
 *    so again every minute until it has one, and once more after a gap in the readings.
 * 2. Whoever keeps the memory answers with it, and with the readings since it was made, which
 *    nobody can hear any more. A newer one may be sent at any time, without being asked.
 * 3. When a model has something to save, the process says its `state`.
 *
 * Who that is: `package-keeper.ts`, in a process that the first thread starts at the first `wants`.
 *
 * It has a channel of its own, `MEMORY_WIRE` in `package-odds.ts`: a memory can be large,
 * and what is on the channel of the questions is read by every thread that trades.
 */
import type { IndexEvent } from "./package-readings"

interface About {
  contractTypeId: string
  /** `ContractType.modelVersion`. A memory for another version is not taken. */
  modelVersion: string
}

export interface WantsMemory extends About {
  kind: "wants"
}

export interface BringsMemory extends About {
  kind: "memory"
  /** What `SignalModel.remember` takes, as JSON can hold it. */
  memory: unknown
  /** The readings since the memory was made, oldest first, as `PackageAsk.index` has them. Before the last two hours the last one of each minute is enough. */
  readings: readonly IndexEvent[]
  /** `saidTs` of the newest state that was kept before this memory was read or made, so the memory is no older than that state. Left out: no state has come since whoever keeps the memory began. */
  stateTs?: number
}

export interface SaysState extends About {
  kind: "state"
  /** When the model said it. Two states of one model never have the same. */
  saidTs: number
  /** What `SignalModel.toSave` gave: a memory that `remember` of this version takes. */
  memory: unknown
}

export type MemoryNews = WantsMemory | BringsMemory | SaysState
