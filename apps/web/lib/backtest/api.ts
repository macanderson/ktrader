/**
 * What the Backtest page and its server say to each other. Types only, so this
 * file is at home on both sides.
 *
 * The server decides what is locked and counts every run. The page asks for a
 * run, gets a ticket that lists what it may load, and reports what came of it.
 */
import type {
  AccountSettings,
  IgnoredInput,
  BacktestResult,
  BacktestStats,
  BacktestVerdict,
  DatasetInfo,
  KnownEvent,
  Reaction,
  Rule,
} from "@ktrader/core"
import type { BookOffers, RunMoney } from "@ktrader/core/account"
import type { Checks } from "@ktrader/core/sim/robust"
import type { TriesBar } from "@ktrader/core/tries"

/** One day of a dataset: one file to load. */
export interface DayView {
  /** The name of its file. Made from the contents, so it never changes. */
  name: string
  /** The UTC day it holds, as "2026-11-30". */
  day: string
  /** Epoch ms of the first open and the last close. */
  from: number
  to: number
  markets: number
  bytes: number
  /** Decided by the server. A locked day is only handed out for the one look of a committed rule. */
  locked: boolean
  /** Events that are not in it, because they had no result in time. Missing where nobody counted them, which is not the same as none. */
  missingEvents?: number
  /** The scheduled news of the day. Missing where the data does not know it, which is not the same as none. */
  events?: KnownEvent[]
}

/** A day of a dataset without a market (`EmptyDay` in `packages/db/src/documents.ts`). There is no file to load. */
export interface EmptyDayView {
  /** The UTC day, as "2026-11-30". */
  day: string
  to: number
  /** All events that close on it. 0 while the price of the contracts is not made, as on a weekend. */
  missingEvents: number
  locked: boolean
}

/** What the days of a run lack. */
export interface MissingEvents {
  events: number
  /** The days that lack some, oldest first. `isEmpty` when the whole day is missing. */
  days: { day: string; events: number; isEmpty: boolean }[]
  /** Days that were saved before missing events were counted. */
  uncountedDays: number
}

/**
 * How a run ended. A run is a try as soon as any of its result was shown. The server
 * cannot see that, so a run counts from its start, and only a report that it ended
 * without a result takes it out again. A run without an end counts: its page was
 * closed, or its report got lost.
 */
export type RunEnd =
  | {
      kind: "result"
      ts: number
      stats: BacktestStats
      verdict: BacktestVerdict
      /** What it made of a sum of money. Missing in a run from before this was worked out. */
      account?: RunMoney
      /** The way that it counts (`SCORING` in `@ktrader/core/sim/scoring`). Missing in a run from before this was written down. */
      scoring?: number
    }
  /** It ended before it showed a result: it was stopped, or the data lacks what the rule needs. Such a run is not a try. */
  | { kind: "problem"; ts: number; problem: string }

/** One line of the record of runs. Written when the run starts, before any data is handed out. */
export interface RunView {
  id: string
  /** When it started, by the server's clock. */
  ts: number
  datasetVersion: string
  ruleHash: string
  rule: Rule
  reaction: Reaction
  /** True for the one look at the locked weeks. */
  locked: boolean
  /** The days it ran on: closes after `from`, up to `to`. */
  from: number
  to: number
  /** What those days lacked when it started. Missing in a run from before this was written down. */
  missing?: MissingEvents
  /** The server runs it and keeps what it came to, for `PATHS.job`. Missing for a run in a browser, and in one from before 2 January 2027. */
  onServer?: true
  end: RunEnd | null
}

export interface DatasetView {
  info: DatasetInfo
  /** Oldest first. */
  days: DayView[]
  /** Whether the first of them is the first day of the series. Not when older ones are still to be read (`earlier-datasets.ts`). */
  isComplete?: boolean
  /** What `tested` and `looks` leave out of a rule. The days from before the dataset began have no say in it. */
  ignored?: IgnoredInput[]
  /** The days in between that have no data at all, oldest first. */
  emptyDays: EmptyDayView[]
  /** The days that are kept from whoever asks (`@ktrader/live/jobs/seal`), oldest first. Missing when there are none, as for a person. */
  sealedDays?: string[]
  /** When the oldest locked week opens. Null when nothing is locked. */
  opensTs: number | null
  /** The end of the last UTC day the history job has looked at. Null when it never ran. */
  through: number | null
  /** Runs that count on this data so far. */
  tries: number
  /** The newest runs that count, newest first. */
  runs: RunView[]
  /** The `backtestHash` of every rule that has shown a result on open days. Only such a rule gets a look at the locked weeks. */
  tested: string[]
  /** Every look at the locked weeks so far, newest first. A rule gets one. */
  looks: RunView[]
  /** The record of runs cannot be read. Until it can, no run can be counted, so none starts. */
  damaged: boolean
}

export interface SavedRuleView {
  id: string
  name: string
  rule: Rule
  ruleHash: string
  updatedTs: number
  /** When its owner called it final. Null while it is a draft. */
  committedTs: number | null
}

export type MissingStorage = "file_storage" | "database"

/** Everything the page needs before a run. */
export interface BacktestSetup {
  /** What is not connected. */
  missing: MissingStorage[]
  /** What could not be read just now, in plain words. */
  problems: string[]
  datasets: DatasetView[]
  rules: SavedRuleView[]
  /** The strategies that the owner deleted, by `bodyHash`. The form offers none of them. */
  gone: string[]
}

export type StartRequest =
  /** Any rule, on open days. */
  | {
      datasetId: string
      locked: false
      rule: Rule
      reaction: Reaction
      /** Days that close after `from`, up to `to`. */
      from: number
      to: number
    }
  /** The one look at the locked weeks, for a saved rule exactly as it was committed. */
  | { datasetId: string; locked: true; ruleId: string; reaction: Reaction }

/** The server's yes to a run, with everything the run needs. */
export interface RunTicket {
  run: RunView
  /** Runs that count on this data so far, this one included. */
  tried: number
  dataset: Pick<DatasetInfo, "id" | "title" | "version" | "lockedFrom"> & {
    from: number
    to: number
  }
  /** What to load, oldest first. A locked run also gets the open days: what it learns, it learns from them. */
  days: DayView[]
  /** What order books really offered (`@ktrader/live/book-offers`). Left out where nobody measured it. */
  offers?: BookOffers
}

/** How a run ended, as the page reports it. */
export type EndReport =
  | {
      kind: "result"
      stats: BacktestStats
      verdict: BacktestVerdict
      account?: RunMoney
      /** That of the page that made it, which can be older than the server. */
      scoring?: number
    }
  | { kind: "problem"; problem: string }

export interface FinishRequest {
  datasetId: string
  end: EndReport
}

export interface FinishAnswer {
  /** The dataset with this run in its record. */
  dataset: DatasetView
}

/** A test that the server runs while the page may be closed. The locked weeks are not for it. */
export interface JobRequest {
  start: Extract<StartRequest, { locked: false }>
  account: AccountSettings
}

/** A finished run with everything that the page shows of one: what its own worker would have said. */
export interface PageResult {
  ticket: RunTicket
  result: BacktestResult
  bar: TriesBar
  noMoney?: string
  fewerDays?: string
  /** Null when they could not be worked out. */
  checks: Checks | null
  /** Whether the record of runs has the result. */
  isSaved: boolean
}

/** How a run on the server stands. One without a result is a refusal. */
export type JobView =
  | {
      state: "running"
      run: string
      startedTs: number
      /** Nobody works on it from then on. */
      endsBy: number
    }
  | { state: "done"; page: PageResult }

export interface CommitRequest {
  name: string
  rule: Rule
}

export interface CommitAnswer {
  rule: SavedRuleView
  rules: SavedRuleView[]
}

export type RefusalReason =
  | "not_allowed"
  | "other_site"
  | "bad_request"
  | "no_file_storage"
  | "no_database"
  | "unreachable"
  | "no_dataset"
  | "damaged_record"
  | "wrong_market"
  | "no_days"
  | "not_saved"
  | "not_committed"
  | "not_tried"
  | "already_looked"
  | "nothing_locked"
  | "locked"
  | "sealed"
  | "no_run"
  | "data_changed"
  /** A run on the server: it has no result, it broke off, or only its numbers were kept. */
  | "no_result"
  | "broke_off"
  | "numbers_only"
  | "bad_sizes"

/** The server's no: what went wrong and what to do now. */
export interface Refusal {
  reason: RefusalReason
  error: string
}

/** Where the page finds the server. */
export const PATHS = {
  setup: "/api/backtest",
  runs: "/api/backtest/runs",
  rules: "/api/backtest/rules",
  jobs: "/api/backtest/jobs",
  job: (runId: string) => `/api/backtest/jobs/${encodeURIComponent(runId)}`,
  result: (runId: string) =>
    `/api/backtest/runs/${encodeURIComponent(runId)}/result`,
  shard: (datasetId: string, name: string, runId: string | null) =>
    `/api/backtest/shards/${encodeURIComponent(datasetId)}/${encodeURIComponent(name)}${
      runId === null ? "" : `?run=${encodeURIComponent(runId)}`
    }`,
} as const
