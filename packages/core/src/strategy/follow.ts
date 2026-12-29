/**
 * Which version of a strategy a bot trades, and when it may move to another one.
 *
 * Each bot stays on its version until its owner upgrades it. A new version is only an
 * offer, and even an upgrade that was asked for waits until the bot holds nothing:
 * a position is closed by the version that opened it.
 */
import { ENGINE_VERSION } from "./version"
import type { StrategyVersion } from "./version"

export type Channel = "stable" | "beta"

export type Follow =
  /** Always this version. */
  | { kind: "pinned"; versionId: string }
  /** Hears about each version that this channel moves to. */
  | { kind: "channel"; channel: Channel }

/** What one bot trades now, and what it follows. */
export interface StrategyPin {
  strategyId: string
  versionId: string
  follow: Follow
}

export interface UpgradePolicy {
  kind: "manual"
  /** The version that the bot's owner has agreed to move to. Null when there is none. */
  approvedVersionId: string | null
}

/**
 * The version to move to now, or null to stay.
 *
 * The approval is for one version. If the channel has moved on since, the bot stays
 * and its owner is asked again.
 *
 * @param channelHead Where the followed channel points. Null when it points nowhere.
 * @param isFlat Whether the bot has neither a position nor an order that may still trade.
 */
export function dueUpgrade(
  pin: StrategyPin,
  channelHead: StrategyVersion | null,
  isFlat: boolean,
  policy: UpgradePolicy
): StrategyVersion | null {
  if (!isFlat || pin.follow.kind === "pinned" || channelHead === null)
    return null
  const isOffered =
    channelHead.strategyId === pin.strategyId &&
    channelHead.id !== pin.versionId &&
    channelHead.publishedTs !== null &&
    channelHead.withdrawnTs === null &&
    channelHead.minEngineVersion <= ENGINE_VERSION
  return isOffered && policy.approvedVersionId === channelHead.id
    ? channelHead
    : null
}
