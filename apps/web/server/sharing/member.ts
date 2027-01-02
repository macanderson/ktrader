/**
 * A user's side of sharing: what the super user shared with them, and one bot that trades it on
 * paper. Every start asks the database what is shared, with that user's own rights, whatever page
 * or agent it comes from. An id that somebody guessed is answered like one that nobody has.
 *
 * REAL MONEY is refused here for everybody (`REAL_MONEY_NEEDS`), and no key is looked for: the
 * owner's is never an answer. `docs/shared-strategies.md` says what has to be there first.
 */
import { createHmac } from "node:crypto"

import { isBotSilent, planFor, planProblem } from "@ktrader/core"
import {
  CAREFUL_LOSS,
  carefulStart,
  LEAST_LOSS,
  lossProblem,
  SHARED_ACCOUNT,
} from "@ktrader/core/strategy/shared"
import { DOLLAR } from "@ktrader/core/units"
import {
  changeBotControl,
  type DocumentStore,
  isSuperUser,
  stopBot,
  type Viewer,
} from "@ktrader/db"
import { isBoolean, isNumber, isText, oneOf, shape } from "@ktrader/db/check"
import { saveSharedStart } from "@ktrader/db/shared-start"
import { tenantOf } from "@ktrader/db/tenant"

import { deploymentLock } from "../../lib/owner/deployment"
import type { SharedShown, SharedStartAsked } from "../../lib/sharing/api"
import type { Answer } from "../http"
import { sharedRuleFor, sharedWith } from "../storage"

import { toldResults } from "./results"
import {
  type BotOfUser,
  holdsOf,
  readBotOfUser,
  sharedBot,
  sharedBotOf,
} from "./use"

export interface SharedTools {
  viewer: Viewer
  store: DocumentStore
  now: () => number
}

export const isSharedStartAsked = shape<SharedStartAsked>({
  id: isText,
  money: oneOf({ paper: true, real: true }),
  mostToLose: isNumber,
  confirms: isBoolean,
})

/** What is missing before a user's bot may trade real money. An operator has to build it: no setting opens it. */
export const REAL_MONEY_NEEDS = [
  "Your own key from Kalshi, kept so that only your bot can use it. ktrader cannot keep one for you yet.",
  "A bot of your own that may send orders to your account at Kalshi. Yours trades with play money only so far.",
]

const yes = <T>(value: T): Answer<T> => ({ ok: true, value })
const no = (status: number, reason: string, error: string): Answer<never> => ({
  ok: false,
  status,
  refusal: { reason, error },
})
const OWN_BOTS = no(
  403,
  "not_allowed",
  "This is for the people that you share strategies with. You have your own bots."
)
const NOT_SHARED = no(
  404,
  "not_shared",
  "This strategy is not shared with you. Load the page again to see what is."
)
const NO_SERVER =
  "Your bot is not running yet, so nothing can be started right now. Ask the person who invited you to switch it on."

/** Empty only where nobody has to sign in. */
const serverKey = (): string => {
  const lock = deploymentLock()
  return lock.state === "locked" ? lock.key : ""
}

/**
 * The id that a user knows a strategy by. It is theirs alone and says nothing about which
 * version it is: the catalog is public, so without the server's key anybody could try every
 * version until one fits, and then read its rule. With another key a page asks for the new ids.
 */
export const sharedIdOf = (viewer: Viewer, versionId: string): string =>
  createHmac("sha256", serverKey())
    .update(`shared:${tenantOf(viewer)}:${versionId}`)
    .digest("hex")
    .slice(0, 16)

/** Why nothing can be started now, whatever the strategy is. Null when something can. */
function whyNotNow(bot: BotOfUser, now: number): string | null {
  const { control, status } = bot
  if (isBotSilent(status?.heartbeatTs ?? 0, now)) return NO_SERVER
  if (control.enabled && !isOverByLoss(bot))
    return "Your bot is on already. Stop it first, then start another strategy."
  if (holdsOf(bot) > 0)
    return "Your bot still holds something from before. Start again once that is over, mostly within the hour."
  return null
}

const isOverByLoss = ({ status, control }: BotOfUser): boolean =>
  status !== null &&
  status.revision >= control.revision &&
  (status.stopReason === "total_loss" || status.stopReason === "drawdown")

export async function readShared({
  viewer,
  store,
  now,
}: SharedTools): Promise<Answer<SharedShown>> {
  if (isSuperUser(viewer)) return OWN_BOTS
  const [shared, bot] = await Promise.all([
    sharedWith(viewer),
    readBotOfUser(store, viewer),
  ])
  const started = shared.find(
    ({ versionId }) => versionId === bot.start?.versionId
  )
  return yes({
    strategies: shared.map(({ versionId, name, explanation, results }) => ({
      ...{ id: sharedIdOf(viewer, versionId), name, explanation },
      results: results && toldResults(results),
    })),
    bot: sharedBot(
      bot,
      started ? sharedIdOf(viewer, started.versionId) : null,
      now()
    ),
    whyNotNow: whyNotNow(bot, now()),
    realMoneyNeeds: [...REAL_MONEY_NEEDS],
    start: {
      ...{ account: SHARED_ACCOUNT, careful: CAREFUL_LOSS, least: LEAST_LOSS },
    },
  })
}

/** What a start would do. Changes nothing. */
export async function planSharedStart(
  { viewer, store, now }: SharedTools,
  { id, money, mostToLose, confirms }: SharedStartAsked
) {
  if (isSuperUser(viewer)) return OWN_BOTS
  const shared = (await sharedWith(viewer)).find(
    ({ versionId }) => sharedIdOf(viewer, versionId) === id
  )
  if (!shared) return NOT_SHARED
  const most = mostToLose * DOLLAR
  const wrong = lossProblem(most)
  if (wrong !== null) return no(400, "most_to_lose", wrong)
  if (money === "real")
    return confirms
      ? no(
          409,
          "no_real_money",
          `Real money is not possible yet, and nothing was started. It still needs: ${REAL_MONEY_NEEDS.join(" ")}`
        )
      : no(
          400,
          "not_confirmed",
          "Confirm first that you can lose this money. Nothing was started."
        )
  const rule = await sharedRuleFor(viewer, shared.versionId)
  if (rule === null) return NOT_SHARED
  const plan = planFor(rule)
  const problem =
    planProblem(plan) ?? whyNotNow(await readBotOfUser(store, viewer), now())
  return problem === null
    ? yes({ shared, plan, most })
    : no(409, "not_now", problem)
}

/** Starts the bot of whoever asks on a strategy that is shared with them, with play money. */
export async function startShared(
  tools: SharedTools,
  asked: SharedStartAsked
): Promise<Answer<string>> {
  const planned = await planSharedStart(tools, asked)
  if (!planned.ok) return planned
  const { viewer, store } = tools
  const { shared, plan, most } = planned.value
  const now = tools.now()
  // First, so that the page never shows a bot without its name.
  await saveSharedStart(store, viewer, {
    ...{ versionId: shared.versionId, ruleHash: shared.ruleHash },
    ...{ name: shared.name, mostToLose: most, startedTs: now },
  })
  await changeBotControl(store, sharedBotOf(viewer), now, () => ({
    ...{ enabled: true, armedTs: now, armedUntil: null, flattenOnStop: false },
    ...{ mode: "paper", plan, ...carefulStart(most, now) },
  }))
  return yes(
    `"${shared.name}" starts with play money. It stops by itself after losing $${most / DOLLAR}.`
  )
}

/** Stops it, whatever state it is in and whether or not the strategy is still shared. */
export async function stopShared({
  viewer,
  store,
  now,
}: SharedTools): Promise<Answer<string>> {
  if (isSuperUser(viewer)) return OWN_BOTS
  await stopBot(store, sharedBotOf(viewer), now())
  return yes(
    "Stopped. Your bot buys nothing more. What it still holds ends with its contract, mostly within the hour."
  )
}
