/** What the Backtest page and its worker say to each other. */
import type { AccountSettings, BacktestResult } from "@ktrader/core"
import type { Checks } from "@ktrader/core/sim/robust"
import type { TriesBar } from "@ktrader/core/tries"

import type { RunTicket } from "./api"

/** One worker does one run. To stop it, the page ends the worker. */
export interface ToWorker {
  type: "run"
  /** Address of the server. */
  origin: string
  /** The server's yes to this run: the rule, the count of tries and the days to load. */
  ticket: RunTicket
  /** The money the rule trades with, next to the test of one contract at a time. */
  account: AccountSettings
}

export type FromWorker =
  /** Days are arriving. Sent once at the start and again after every day. */
  | {
      type: "loading"
      runId: string
      /** Bytes so far, and of all days together. */
      loaded: number
      total: number
      /** Days so far, and all of them. */
      days: number
      ofDays: number
    }
  /** Every day is here and the rule is being replayed. No number comes before the end. */
  | { type: "running"; runId: string }
  | {
      type: "done"
      runId: string
      result: BacktestResult
      bar: TriesBar
      /** Why the result has no money in it, in words for the owner. The rule itself could be tested. */
      noMoney?: string
      /** Why the test covers fewer days than were picked, in words for the owner. */
      fewerDays?: string
    }
  /** No result. `problem` says why, in words for the owner. */
  | { type: "failed"; runId: string; problem: string }
  /**
   * How far the result can be trusted. It follows `done` from the same worker, so
   * no number of the result waits for it. Null when it could not be worked out.
   */
  | { type: "checks"; runId: string; checks: Checks | null }
