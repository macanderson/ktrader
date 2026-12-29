/**
 * Where the bot can trade: on paper, with real money on Kalshi, or on Kalshi's
 * demo exchange.
 */
import type { BotSwitches, RunMode } from "@ktrader/core"
import type { Account } from "@ktrader/core/risk/account"
import { KalshiGateway } from "@ktrader/kalshi/gateway"
import type { GatewayOptions } from "@ktrader/kalshi/gateway"
import type { KalshiCredentials } from "@ktrader/kalshi/sign"

import { createPaperGateway } from "./paper-gateway"
import type { Venue } from "./trader"

export type TradeKey =
  { credentials: KalshiCredentials } | { credentials: null; why: string }

export interface VenueOptions {
  switches: BotSwitches
  /** Names this process. Paper fills carry it, so that no id comes twice. */
  holder: string
  /** The key for the demo exchange. Null when none is set. */
  demoKey: KalshiCredentials | null
  /** The key that may trade with real money, or one sentence that says why there is none. */
  tradeKey: TradeKey
  /** For tests: a stand-in for the exchange on this computer, and its timing. */
  gateway?: Pick<GatewayOptions, "hosts" | "timing" | "now">
}

/**
 * Opens the place to trade for a mode, or throws one plain sentence that says
 * why not. A process reads the prices of one exchange, so it trades on paper
 * against the real prices or on the demo exchange against the demo's, not both.
 */
export function venueOpener(
  options: VenueOptions
): (mode: RunMode, account: Account, now: number) => Venue {
  const { switches, holder, demoKey, tradeKey } = options
  let opened = 0
  return (mode, account, now) => {
    switch (mode) {
      case "paper": {
        if (switches.allowDemo)
          throw new Error(
            "This bot reads the prices of the demo exchange, because BOT_ALLOW_DEMO=true is set. Paper trading needs the real prices. Start the bot without that setting, or change the plan to the demo exchange."
          )
        opened += 1
        const gateway = createPaperGateway({
          account,
          id: `${holder}-${opened}`,
          now,
        })
        return {
          gateway,
          quietSinceTs: () => gateway.quietSinceTs,
          hear: (event, ts) => {
            gateway.hear(event, ts)
          },
          advance: (ts) => {
            gateway.advance(ts)
          },
        }
      }
      case "demo": {
        if (!switches.allowDemo)
          throw new Error(
            "The demo exchange is not allowed here. Set BOT_ALLOW_DEMO=true in the bot's environment."
          )
        if (!demoKey)
          throw new Error(
            "The demo exchange needs a key of its own. Set KALSHI_DEMO_API_KEY_ID and KALSHI_DEMO_PRIVATE_KEY in the bot's environment."
          )
        const gateway = new KalshiGateway({
          ...options.gateway,
          mode: "demo",
          credentials: demoKey,
        })
        return { gateway }
      }
      case "live": {
        if (switches.allowDemo)
          throw new Error(
            "This bot reads the prices of the demo exchange, because BOT_ALLOW_DEMO=true is set. Real money needs the real prices. Start the bot without that setting."
          )
        if (tradeKey.credentials === null) throw new Error(tradeKey.why)
        const gateway = new KalshiGateway({
          ...options.gateway,
          mode: "live",
          allowLive: true,
          credentials: tradeKey.credentials,
        })
        return { gateway }
      }
    }
  }
}
