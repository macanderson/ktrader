/**
 * Where the bot can trade: on paper, or on Kalshi's demo exchange. Real money
 * is not connected in this version, whatever the settings say.
 */
import type { BotSwitches, RunMode } from "@ktrader/core"
import type { LiveCheck } from "@ktrader/core/go-live/checks"
import type { Account } from "@ktrader/core/risk/account"
import { KalshiGateway } from "@ktrader/kalshi/gateway"
import type { GatewayOptions } from "@ktrader/kalshi/gateway"
import type { KalshiCredentials } from "@ktrader/kalshi/sign"

import { createPaperGateway } from "./paper-gateway"
import type { Venue } from "./trader"

export interface VenueOptions {
  switches: BotSwitches
  /** Names this process. Paper fills carry it, so that no id comes twice. */
  holder: string
  /** The key for the demo exchange. Null when none is set. */
  demoKey: KalshiCredentials | null
  /** Makes the go-live checks, `liveChecks` of `packages/core`. Nothing does so yet. */
  liveChecks?: (now: number) => readonly LiveCheck[]
  /** For tests: a stand-in for the demo exchange on this computer, and its timing. */
  gateway?: Pick<GatewayOptions, "hosts" | "timing" | "now">
}

const NOT_CONNECTED =
  "This version of the bot does not trade with real money. It trades on paper and on the demo exchange."

/**
 * The one way to real money. It takes the answers of `liveChecks` and refuses
 * unless every check passed. With all of them passed it still refuses: this
 * version has no gateway for real money.
 */
export function openLive(checks: readonly LiveCheck[]): Venue {
  const failed = checks.find(({ ok }) => !ok)
  if (failed)
    throw new Error(
      `Real money needs every go-live check to pass. ${failed.reason}`
    )
  if (checks.length === 0)
    throw new Error("Real money needs the go-live checks. None was made.")
  throw new Error(NOT_CONNECTED)
}

/**
 * Opens the place to trade for a mode, or throws one plain sentence that says
 * why not. A process reads the prices of one exchange, so it trades on paper
 * against the real prices or on the demo exchange against the demo's, not both.
 */
export function venueOpener(
  options: VenueOptions
): (mode: RunMode, account: Account, now: number) => Venue {
  const { switches, holder, demoKey } = options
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
          // Never "live": this function has no way to make a gateway for real money.
          mode: "demo",
          credentials: demoKey,
        })
        return { gateway }
      }
      case "live":
        if (options.liveChecks) return openLive(options.liveChecks(now))
        throw new Error(NOT_CONNECTED)
    }
  }
}
