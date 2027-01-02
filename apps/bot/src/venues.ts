/**
 * Where the bot can trade: on paper, with real money on Kalshi, or on Kalshi's
 * demo exchange.
 */
import { KalshiGateway } from "@ktrader/kalshi/gateway"
import type { GatewayOptions } from "@ktrader/kalshi/gateway"
import type { KalshiCredentials } from "@ktrader/kalshi/sign"

import type { VenueSwitches } from "./config"
import { createPaperGateway } from "./paper-gateway"
import type { PaperGatewayOptions } from "./paper-gateway"
import type { TraderOptions, Venue } from "./trader"

export type TradeKey =
  { credentials: KalshiCredentials } | { credentials: null; why: string }

export interface VenueOptions {
  switches: VenueSwitches
  /** Names this process. Paper fills carry it, so that no id comes twice. */
  holder: string
  /** The key for the demo exchange. Null when none is set. */
  demoKey: KalshiCredentials | null
  /** The key that may trade with real money, or one sentence that says why there is none. */
  tradeKey: TradeKey
  /** `now` is the clock of the process, which goes by Kalshi's time. The rest is for tests: a stand-in for the exchange on this computer, and its timing. */
  gateway?: Pick<GatewayOptions, "hosts" | "timing" | "now">
  /** Hears what becomes of every paper order: `OrderNotes.hearPaper`. */
  paperTrace?: PaperGatewayOptions["trace"]
}

/**
 * Opens the place to trade for a mode, or throws one plain sentence that says
 * why not. A process reads the prices of one exchange, so it trades on paper
 * against the real prices or on the demo exchange against the demo's, not both.
 */
export function venueOpener(options: VenueOptions): TraderOptions["open"] {
  const { switches, holder, demoKey, tradeKey } = options
  let opened = 0
  const atKalshi = (
    exchange: Pick<
      GatewayOptions,
      | "mode"
      | "allowLive"
      | "credentials"
      | "ownGroups"
      | "subaccount"
      | "shard"
    >
  ): Venue => ({
    gateway: new KalshiGateway({ ...options.gateway, ...exchange }),
  })
  return (mode, account, now, ownGroups, shard, subaccount) => {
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
          trace: options.paperTrace,
        })
        return {
          gateway,
          quietSinceTs: () => gateway.quietSinceTs,
          left: (book) => gateway.left(book),
          hear: (event, ts) => {
            gateway.hear(event, ts)
          },
          advance: (ts) => {
            gateway.advance(ts)
          },
          setBack: (ms) => {
            gateway.setBack(ms)
          },
          settle: (ticker, result, ts) => {
            gateway.settle(ticker, result, ts)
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
        return atKalshi({ mode, credentials: demoKey, ownGroups, shard })
      }
      case "live": {
        if (switches.allowDemo)
          throw new Error(
            "This bot reads the prices of the demo exchange, because BOT_ALLOW_DEMO=true is set. Real money needs the real prices. Start the bot without that setting."
          )
        if (tradeKey.credentials === null) throw new Error(tradeKey.why)
        const { credentials } = tradeKey
        return atKalshi({
          mode,
          allowLive: true,
          credentials,
          ownGroups,
          subaccount: subaccount ?? switches.tradeSubaccount,
          shard,
        })
      }
    }
  }
}
