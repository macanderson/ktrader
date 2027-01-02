/**
 * What the bot of a user does with a strategy that was shared with them. It is their first bot on
 * paper, which a process of its own runs (`apps/bot/src/member-process.ts`).
 */
import type { BotControl, BotStatus, BotStatusDetails } from "@ktrader/core"
import { isBotSilent } from "@ktrader/core"
import { rulesOf } from "@ktrader/core/plan-legs"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import {
  type BotOwner,
  type DocumentStore,
  readBotControl,
  readBotStatus,
  type Viewer,
} from "@ktrader/db"
import { readSharedStart, type SharedStart } from "@ktrader/db/shared-start"

import type { SharedBot } from "../../lib/sharing/api"

export const sharedBotOf = (viewer: Viewer): BotOwner => ({
  ...viewer,
  side: "paper",
})

export interface BotOfUser {
  start: SharedStart | null
  control: BotControl
  status: (BotStatus & BotStatusDetails) | null
}

/** Rejects when the store does not answer: nobody can say then what the bot does. */
export async function readBotOfUser(
  store: DocumentStore,
  viewer: Viewer
): Promise<BotOfUser> {
  const owner = sharedBotOf(viewer)
  let failure: unknown = null
  const [start, { control }, status] = await Promise.all([
    readSharedStart(store, viewer),
    readBotControl(store, owner, (error) => {
      failure = error ?? new Error("The store did not answer.")
    }),
    readBotStatus(store, owner),
  ])
  if (failure !== null)
    throw failure instanceof Error ? failure : new Error("No answer.")
  return { start, control, status }
}

/** How many markets it still holds something in, or has an order in. */
export const holdsOf = ({ status }: Pick<BotOfUser, "status">): number =>
  new Set(
    [...(status?.positions ?? []), ...(status?.openOrders ?? [])].map(
      ({ ticker }) => ticker
    )
  ).size

/** Whether it trades the strategy with this `bodyHash` now, or still holds something of it. */
export function usesStrategy(bot: BotOfUser, ruleHash: string): boolean {
  const planned = bot.control.plan
    ? rulesOf(bot.control.plan).some((rule) => bodyHash(rule) === ruleHash)
    : false
  return (
    (planned && bot.control.enabled) ||
    (holdsOf(bot) > 0 && (planned || bot.status?.strategy === ruleHash))
  )
}

const STOPPED_BY_LOSS = ["daily_loss", "total_loss", "drawdown"]

/** @param id The id of what was started, as `member.ts` gives it out. Null once it is not shared any more. */
export function sharedBot(
  { start, control, status }: BotOfUser,
  id: string | null,
  now: number
): SharedBot | null {
  if (start === null) return null
  // What the bot said before this start is about another account.
  const isHeard = status !== null && status.revision >= control.revision
  const holds = holdsOf({ status })
  const state = ((): SharedBot["state"] => {
    if (!control.enabled) return "off"
    if (id === null) return "ended"
    if (isHeard && STOPPED_BY_LOSS.includes(status.stopReason ?? ""))
      return "limit"
    if (isBotSilent(status?.heartbeatTs ?? 0, now)) return "silent"
    return isHeard ? "on" : "waiting"
  })()
  const worth = status?.worth ?? status?.cash
  return {
    ...{ name: start.name, id, startedTs: start.startedTs },
    ...{ mostToLose: start.mostToLose, state, holds },
    money:
      isHeard && worth !== undefined
        ? { worth, made: status.pnlTotal, atRisk: status.atRisk }
        : null,
  }
}
