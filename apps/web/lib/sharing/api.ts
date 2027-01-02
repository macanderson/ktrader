/** What the addresses `/api/sharing` (the super user) and `/api/shared` (everybody else) send and take. */
import type { Micros } from "@ktrader/core"
import type { MadeOnTen, HowSure } from "@ktrader/core/strategy/shared"

import type { TwoScores } from "@/app/strategies/picked"

/** One result in the words of a page: what ten dollars in trades made, and how sure that is. */
export interface ToldResult {
  trades: number
  days: number
  sure: HowSure
  /** Null without a trade. */
  onTen: MadeOnTen | null
}

export interface ToldResults {
  /** When this was counted. */
  asOfTs: number
  /** What a person calls the contracts: "Bitcoin". */
  contracts: string
  test: ToldResult
  paper: ToldResult
  real: ToldResult
}

/* The super user */

/** Somebody who can have a strategy. */
export interface SharingUser {
  userId: string
  /** Their name, or their address while nobody gave one. */
  name: string
}

/** Somebody whose bot trades a strategy right now, or still holds something of it. */
export interface StrategyUse {
  userId: string
  name: string
  isOn: boolean
  /** How many contracts' markets it holds something in. */
  holds: number
}

/** What users read of a strategy, and who they are. */
export interface SharingOffer {
  name: string
  explanation: string
  isForAll: boolean
  /** The ids of those who have it by name. */
  users: string[]
}

export interface SharingRow {
  /** A version of the catalog, `name@n`, or `own-<hash>@1` for a saved rule. */
  strategy: string
  /** What the super user calls it. */
  title: string
  /** The strategy that it is a version of, or "Your saved rules". */
  group: string
  scores: TwoScores | null
  /** Why there are no scores. Empty when there are. */
  unscored: string
  results: ToldResults
  /** Null while it was never shared. */
  offer: SharingOffer | null
  usedBy: StrategyUse[]
}

export interface SharingShown {
  rows: SharingRow[]
  users: SharingUser[]
  /** What could not be read, in sentences. */
  problems: string[]
}

/** Says who may use a strategy from now on. Nobody, when it is for all to nobody. */
export interface SharingAsked {
  strategy: string
  isForAll: boolean
  users: string[]
  /** Left out, they stay. The first time both are needed. */
  name?: string
  explanation?: string
  /** The ids of those who trade it and would lose it, once somebody has read that they do. */
  seen?: string[]
}

/* Everybody else */

export interface SharedShown {
  strategies: {
    /** Made up for this user alone. It says nothing about the strategy. */
    id: string
    name: string
    explanation: string
    /** Null while nobody wrote them down. */
    results: ToldResults | null
  }[]
  bot: SharedBot | null
  /** Why no bot can be started right now, in a sentence. Null when one can. */
  whyNotNow: string | null
  /** What real money still needs, a sentence each. */
  realMoneyNeeds: string[]
  start: { account: Micros; careful: Micros; least: Micros }
}

/** The bot of this user since they started it. */
export interface SharedBot {
  /** The strategy as it was called that day. */
  name: string
  /** Null when it is not shared with them any more. */
  id: string | null
  startedTs: number
  mostToLose: Micros
  /**
   * - `on`: it trades.
   * - `waiting`: it was started and has not said so yet.
   * - `silent`: it is on and nobody has heard of it for a minute.
   * - `ended`: sharing ended. It opens nothing new.
   * - `limit`: it lost as much as it may, for good or for the day.
   * - `off`: this user stopped it.
   */
  state: "on" | "waiting" | "silent" | "ended" | "limit" | "off"
  /** How many markets it holds something in. */
  holds: number
  /** What the play account is worth, what it made in all and what open trades could still lose. Null until the bot said so. */
  money: { worth: Micros; made: Micros; atRisk: Micros } | null
}

export interface SharedStartAsked {
  id: string
  money: "paper" | "real"
  /** In whole dollars. */
  mostToLose: number
  /** "I can lose this money", for real money. */
  confirms: boolean
}
