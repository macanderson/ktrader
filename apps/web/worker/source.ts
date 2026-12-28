import type { Desk } from "@ktrader/core"
import type { Engine } from "@ktrader/core/live/engine"

/** The side of the engine that takes data in. */
export type Intake = Pick<Engine, "push" | "update">

/** Where the engine's data comes from: the real market or a made-up one. */
export interface Source {
  /** Starts, also again after `close`. */
  open(): void
  close(): void
  /**
   * Hands over whatever is due and returns the time to read the engine at.
   * Called a few times a second, with the last desk to show what is missing.
   */
  advance(last: Desk | null): number
}
