/**
 * What the pages are told about all bots, about one run and about the runs of one
 * strategy version. The server's side is `api/bots`. Every figure comes from
 * `@ktrader/core`: `runLedger`, `ledgerTotals`, `againstTest` and `projectedMonths`.
 */
import type { Micros, RunMode, StopReason } from "@ktrader/core"
import type { BotList, ListedBot } from "@ktrader/core/bots/list"
import type { Activity } from "@ktrader/core/records/activity"
import type {
  LedgerTotals,
  LedgerTrade,
} from "@ktrader/core/records/run-ledger"
import type { AgainstTest } from "@ktrader/core/strategy/against-test"
import type {
  NothingProjected,
  ProjectedMonths,
} from "@ktrader/core/strategy/projected-months"
import type { FeedState } from "@ktrader/ui/lib/contract"

import type { SetLeg } from "../bot/plan-set"

/** What a run made, without its curve. */
export type RunTotals = Omit<LedgerTotals, "curve">

/** How a run compares with its tests. Null when the tests could not be read. `no_strategy`: no strategy of the run is for the chosen contracts. */
export type RunAgainst = AgainstTest | "no_strategy" | null

/** One run in a list: what it made, and how that compares with the tests of what it trades. */
export interface RunLine {
  id: string
  /** The id of its bot on the list. */
  bot: string
  mode: RunMode
  startedTs: number
  /** Null while it goes on, and for one that was cut off. */
  endedTs: number | null
  stopReason: StopReason | null
  totals: RunTotals
  /** Null when the tests could not be read. */
  against: RunAgainst
}

/** One strategy of a run on one series. */
export interface RunPart {
  /** Its name in the plan of the run. Null in a run of one rule. */
  leg: string | null
  /** `bodyHash` of its rule: the version, when it is one of the catalog. */
  hash: string
  strategy: string
  /** What people call the contracts that it trades. */
  contracts: string
  series: string
  totals: RunTotals
  /** Null when the tests could not be read. */
  against: AgainstTest | null
}

export interface RunLedger {
  now: number
  bot: ListedBot
  /** Every series that one of `runs` traded or its plan names, whatever was chosen. Missing from a backend older than the pages. */
  series?: string[]
  /** The newest runs of this bot, newest first. */
  runs: RunLine[]
  /** The run that was asked for, or the newest. Null for a bot that never ran. */
  run:
    | (RunLine & {
        /** Newest first. */
        trades: LedgerTrade[]
        /** The profit after each trade that is over. */
        curve: LedgerTotals["curve"]
        parts: RunPart[]
        /** Each month beside what the tests had projected for it. A word says why nothing was projected. Null when the tests could not be read. Missing from a backend older than the pages: they go live some minutes before it (`docs/web-on-aws.md`). */
        months?: ProjectedMonths | NothingProjected | null
        /** False when the signal log did not answer: then no trade says what its edge was. */
        knowsEdges: boolean
        /** The sums of every contract of this run, whatever was chosen. Missing from a backend older than the pages, which also narrows nothing. */
        every?: RunTotals
        /** How often the bot checked in this run, and what came of it. Null where only some contracts were chosen: the bot counts all together. Missing from a backend older than the pages. */
        did?: Activity | null
      })
    | null
}

/** The runs that a strategy version took part in, whichever bot it was. `totals` and `against` are about its own trades only. */
export interface VersionRuns {
  now: number
  runs: (RunLine & { botName: string; contracts: string })[]
}

/** How a bot is, in a word. */
export interface BotWord {
  word: string
  dot: FeedState
  /** Something wants the owner's attention: `line` says what. */
  trouble: boolean
  line: string | null
}

export interface BotLine {
  bot: ListedBot
  state: BotWord
  /** Whether it may open positions as its commands stand. */
  isOn: boolean
  /** What it trades. Null when nothing was assigned to it yet. */
  strategy: string | null
  /** What it can trade with right now: its paper account, or its part of the capital in its account at Kalshi. Null when it has not said yet. */
  account: Micros | null
  /** The newest run. Null for a bot that never ran, and while the database does not answer. */
  run: RunLine | null
}

export interface BotsView {
  now: number
  /** The bots in use, those with real money first. */
  bots: BotLine[]
  /** Those that were put away, with their last run. */
  away: { bot: ListedBot; run: RunLine | null }[]
  /** The capital of every account at Kalshi that the bots with real money trade in, added up. Null when none of them has said. */
  capital: Micros | null
  /** The series that a bot with real money trades or holds something on. No other one may trade them with real money: `seriesProblem` in the core says why. */
  taken: string[]
  /** Why no bot can be made right now, as a sentence. Null when one can. */
  noNewBot: string | null
  /** The paper bots that are missing, one for each strategy version without a bot of its own (`each-version.ts`). Empty only when none is missing: an open question closes then (`stillMissing`). Null while nobody can tell: no bot can be made (`noNewBot`), file storage did not answer, or what a paper bot was told cannot be read. */
  toMake: VersionBot[] | null
  /** Why there are no runs here, as a sentence. Null when they were read. */
  problem: string | null
}

/** A paper bot for one strategy version. */
export interface VersionBot {
  /** Its id in the catalog, like `above-98@1`. */
  version: string
  /** The change that makes the bot and starts it. */
  change: Extract<BotListChange, { kind: "create" }>
}

/** What can be done to the list of bots. */
export type BotListChange =
  | {
      kind: "create"
      name: string
      side: ListedBot["side"]
      /** The one series of a bot with real money. Null on paper. */
      series: string | null
      /** Its share of the capital in hundredths of a percent. Null on paper. */
      share: number | null
      /** With real money: the number of its account at Kalshi. Left out, the one of the bot `real`. */
      subaccount?: number
      /** The strategies, as `assign_set` takes them. */
      legs: SetLeg[]
      /** Whether it begins to trade at once. */
      starts: boolean
    }
  | { kind: "rename"; bot: string; name: string }
  /** By bot, in hundredths of a percent. The others keep their proportions in what is left. */
  | { kind: "shares"; shares: Readonly<Record<string, number>> }
  | { kind: "put_away"; bot: string }

export interface ListAnswer {
  bots: BotList
  /** The bot that this was about. Null for the shares. */
  bot: ListedBot | null
  /** Why a bot that was made does not trade yet, as a sentence. Null when all went well. */
  problem: string | null
}
