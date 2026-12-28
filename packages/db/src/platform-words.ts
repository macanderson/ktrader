/**
 * The words of the platform that the tables use.
 *
 * `packages/core/src/platform` is where these types belong. It is written at the
 * same time as this file, so until it is on the main branch the few that storage
 * needs are here, with the same names and the same spelling.
 */
import type { Rule } from "@ktrader/core"

/** What a grant opens. Each one needs the one before it, for the same contract type. */
export type GrantFeature = "signals" | "bot" | "strategy"

export type ProductState = "draft" | "on_sale" | "retired"

export type PriceKind = "flat" | "profit_share" | "flat_and_profit_share"

export type PriceInterval = "month" | "year"

export type GrantSource = "subscription" | "operator"

/** What a data source allows its data to be used for. */
export type SourceUse = "internal" | "derived" | "display"

export type Gate = "signals" | "bots" | "profit_share"

/** What a customer's bot trades: a strategy they subscribe to, or a rule of their own. */
export type BotStrategy =
  | {
      kind: "strategy"
      contractTypeId: string
      strategyId: string
      version: number
    }
  | { kind: "rule"; contractTypeId: string; rule: Rule; checksum: string }

export type AccountState = "active" | "suspended" | "closed"

/** `past_due` is the time after a failed payment in which access goes on. */
export type SubscriptionState =
  "trialing" | "active" | "past_due" | "paused" | "ended"

export type ConnectionState = "active" | "failing" | "revoked"

/** A bot that was put away keeps its history, because statements refer to it. */
export type BotPlace = "active" | "archived"

export type PackageState = "draft" | "published"

export type StatementState = "draft" | "in_review" | "final" | "charged"
