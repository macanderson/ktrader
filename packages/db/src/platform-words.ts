/**
 * The words of the platform that the tables use. What core knows comes from
 * there. The rest is about storage only.
 */
import type { Grant } from "@ktrader/core/platform/access"
import type { Feature, Price, Product } from "@ktrader/core/platform/catalog"
import type { GateId } from "@ktrader/core/platform/sale"

export type { SourceUse } from "@ktrader/core/platform/rights"
export type { BotStrategy } from "@ktrader/core/platform/strategy"

export type GrantFeature = Feature
export type GrantSource = Grant["source"]
export type ProductState = Product["state"]
export type PriceKind = Price["kind"]
export type PriceInterval = Price["interval"]
export type Gate = GateId

export type AccountState = "active" | "suspended" | "closed"

/** `past_due` is the time after a failed payment in which access goes on. */
export type SubscriptionState =
  "trialing" | "active" | "past_due" | "paused" | "ended"

export type ConnectionState = "active" | "failing" | "revoked"
/** What Kalshi takes: https://docs.kalshi.com/getting_started/api_keys */
export type KeyType = "ed25519" | "rsa"

/** A bot that was put away keeps its history, because statements refer to it. */
export type BotPlace = "active" | "archived"

export type StatementState = "draft" | "in_review" | "final" | "charged"
