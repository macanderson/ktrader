/**
 * The list of sessions in the agent's drawer: conversations and coding sessions in one list. What
 * the page and the server both know of it. `server/agent/session-list.ts` makes the list.
 */
import type { CodingEntry, CodingPull } from "@ktrader/agent/sessions"

export const SESSION_KINDS = ["chat", "coding"] as const
export type SessionKind = (typeof SESSION_KINDS)[number]

/**
 * How a session stands. Only `server/agent/session-status.ts` decides it, from what is stored.
 * - `waiting`: it asked the owner something and rests until there is an answer.
 * - `stopped`: somebody stopped it.
 */
export const SESSION_STATUSES = [
  "working",
  "waiting",
  "failed",
  "queued",
  "stopped",
  "done",
] as const
export type SessionStatus = (typeof SESSION_STATUSES)[number]

export const STATUS_WORDS: Record<SessionStatus, string> = {
  working: "Working",
  waiting: "Waits for you",
  failed: "Failed",
  queued: "In the queue",
  stopped: "Stopped",
  done: "Done",
}

export const TOPICS = [
  "research",
  "strategies",
  "markets",
  "app",
  "account",
  "other",
] as const
export type Topic = (typeof TOPICS)[number]

export const TOPIC_NAMES: Record<Topic, string> = {
  research: "Research",
  strategies: "Strategies and bots",
  markets: "Markets and data",
  app: "App and code",
  account: "Account and settings",
  other: "Other",
}

export const isOneOf = <T extends string>(
  all: readonly T[],
  value: unknown
): value is T => (all as readonly unknown[]).includes(value)

export interface SessionRow {
  kind: SessionKind
  id: string
  title: string
  topic: Topic
  status: SessionStatus
  /** Why it failed, in a few words, or what it asks. */
  note: string | null
  updatedTs: number
  isArchived: boolean
  /** The conversation that it was branched from. `isThere` is false once that one was deleted. */
  from: { id: string; title: string; isThere: boolean } | null
  /** Null for a conversation. */
  coding: {
    repository: string
    costUsd: number
    /** False when part of the cost is a cautious guess. */
    isCostReported: boolean
    pull: CodingPull | null
  } | null
}

export const GROUPINGS = ["time", "topic"] as const
export type Grouping = (typeof GROUPINGS)[number]

export interface SessionGroup {
  /** `waiting`, `today`, `yesterday`, `week`, `month`, `m-2026-11`, `topic-research` or `archived`. */
  id: string
  title: string
  count: number
  /** How many of them are in a state that has to be seen also while the group is closed. */
  states: { working: number; waiting: number; failed: number }
  /** The newest of them. None for a closed group. */
  rows: SessionRow[]
  /** Give it back to get the rows after these. Null when there are none. */
  next: string | null
}

export interface SessionsShown {
  groups: SessionGroup[]
  /** How many are archived, whether they are shown or not. */
  archived: number
  /** All coding sessions of the server, the archived ones too. Null without a server for them. */
  coding: { count: number; costUsd: number; isCostReported: boolean } | null
  /** Why a part is missing. */
  problem: string | null
}

/** A coding session as the drawer shows it. */
export interface CodingShown {
  row: SessionRow
  branch: string
  entries: CodingEntry[]
  /** Give it as `after` to get what is newer. */
  next: number
  /** How many entries come before these. */
  from: number
}

/** How many rows a group begins with, and how many each "Read more" brings. */
export const ROWS_A_PAGE = 10
/** The most that one answer brings of a group. */
export const MOST_ROWS = 50

export interface SessionsAsked {
  kind: SessionKind | "all"
  by: Grouping
  /** Whether the group of the archived ones comes along. */
  archived: boolean
  /** How many rows each group shows. 0 for a closed one. A group that is not named decides for itself. */
  rows: Readonly<Record<string, number>>
  /** Only this group, and its rows after `cursor`. */
  group?: string | undefined
  cursor?: string | undefined
  limit: number
}

/**
 * The answer after which a branch ends: that of the message `turn`. For what was said before the
 * server kept conversations, the number of things said up to it.
 */
export type BranchPoint = { turn: string } | { said: number }

/** What the page asks the server to change. */
export type SessionChange =
  | { do: "archive"; kind: SessionKind; id: string; archived: boolean }
  | { do: "topic"; kind: SessionKind; id: string; topic: Topic }
  | { do: "delete"; kind: SessionKind; id: string }
  | { do: "branch"; id: string; to: string; after: BranchPoint }
  /** A conversation that only this browser has, from before the server kept them. */
  | { do: "keep"; id: string; said: unknown }
  | { do: "send"; id: string; text: string }
  | { do: "stop"; id: string }

/* ---- Topics ---- */

/**
 * The words that speak for a topic, in the order that decides a tie. They were chosen from the
 * titles of the first 44 coding sessions.
 */
const SPEAKS_FOR: readonly (readonly [Topic, RegExp])[] = [
  [
    "research",
    /\b(experiments?|study|studies|research|hypothesis|hypotheses|backtests?|edges?|tested|tests? of|own past|spread widens)\b/g,
  ],
  [
    "account",
    /\b(accounts?|deposits?|withdrawals?|balances?|statements?|sign-?ins?|log-?ins?|passwords?|users?|invitations?|tenants?|settings?|keys?|subscriptions?)\b/g,
  ],
  [
    "strategies",
    /\b(bots?|strategy|strategies|trades?|trading|stakes?|orders?|paper|exits?|rules?|bids?|kelly|limits?)\b/g,
  ],
  [
    "app",
    /\b(chat|pages?|app|ui|buttons?|drawer|issues?|github|pull requests?|ci|deploys?|code|lab|reports?|screens?|menus?|widgets?|agents?|sessions?|markdown|in production)\b/g,
  ],
  [
    "markets",
    /\b(recorders?|feeds?|parquet|clickhouse|tape|index|prices?|markets?|odds|contracts?|kalshi|polymarket|kraken|bitstamp|coinbase|bitcoin|btc|ethereum|eth|solana|dogecoin|crypto|data|news|currency|currencies|fx|gold|oil|series)\b/g,
  ],
]

/**
 * The topic of a session, from its title or its first message. Most words win. It costs nothing and
 * says the same each time. It is asked once, and the answer is stored with the session.
 */
export function topicOf(text: string, otherwise: Topic = "other"): Topic {
  const words = text.toLowerCase().slice(0, 600)
  let best: Topic = otherwise
  let most = 0
  for (const [topic, pattern] of SPEAKS_FOR) {
    const found = words.match(pattern)?.length ?? 0
    if (found > most) {
      most = found
      best = topic
    }
  }
  return best
}

const LONGEST_TITLE = 90
/** The title of a conversation: its first message, as much as a line holds. */
export function titleOf(message: string): string {
  const line = message.trim().replace(/\s+/g, " ")
  if (line.length <= LONGEST_TITLE) return line || "Conversation"
  const cut = line.slice(0, LONGEST_TITLE)
  const end = Math.max(cut.lastIndexOf(" "), LONGEST_TITLE / 2)
  return `${cut.slice(0, end).trimEnd()}…`
}

/** What a session cost, in the words of a row. */
export function costWords(costUsd: number, isReported: boolean): string {
  const amount =
    costUsd > 0 && costUsd < 0.01
      ? "under $0.01"
      : `$${costUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  return isReported ? amount : `about ${amount}`
}
