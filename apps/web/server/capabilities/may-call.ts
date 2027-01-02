/**
 * Asks `callProblem` of `@ktrader/core/platform/capability`, the one rule for who may use a
 * capability, on every way in. The agent of the app, an MCP client and the command line are
 * agents there, and each may do everything but send money away.
 */
import { botOf, type Listed } from "@ktrader/capabilities/capability"
import {
  CAPABILITIES,
  isCapabilityName,
  listAll,
} from "@ktrader/capabilities/registry"
import type { CapabilityName } from "@ktrader/capabilities/registry"
import type { WayIn } from "@ktrader/capabilities/approval"
import { callProblem, type Capability } from "@ktrader/core/platform/capability"
import { botIdOf, type BotOwner, tenantOf, type Viewer } from "@ktrader/db"

import type { Answer } from "../http"

import { mayUse } from "./access"
import { no } from "./handler"

/** A contract as core's rule reads it. */
export const declared = (name: CapabilityName): Capability => {
  const { title, effect } = CAPABILITIES[name]
  const bot = botOf(CAPABILITIES[name])
  return { id: name, title, effect, onBot: bot === "named" || bot === "paper" }
}

/**
 * Why a program may not do this. Null when it may.
 * @param bot The bot that the call acts on. Null when it is about none or about several.
 */
export function agentProblem(
  name: CapabilityName,
  bot: BotOwner | null,
  {
    viewer,
    via,
    agentId = via,
  }: { viewer: Viewer; via: WayIn; agentId?: string }
): Answer<never> | null {
  const capability = declared(name)
  const accountId = tenantOf(viewer)
  const problem = callProblem(
    { kind: "agent", accountId, agentId },
    capability,
    {
      // The bot came from the list of this tenant. Another's is never read.
      accountId: bot ? tenantOf(bot) : accountId,
      bot: bot && { id: botIdOf(bot) },
    }
  )
  return problem && no(403, problem.code, problem.reason)
}

/** What this program may use, as it is listed to it: `invoke` refuses it all the others. */
export const listFor = (asker: {
  viewer: Viewer
  via: WayIn
}): readonly Listed[] =>
  listAll().filter(({ name }) => {
    if (!isCapabilityName(name)) return false
    const { viewer } = asker
    // Which bot makes no difference to the rule, only that a call names one.
    const bot = declared(name).onBot
      ? { ...viewer, side: "paper" as const }
      : null
    return (
      mayUse(viewer, CAPABILITIES[name].needs) &&
      agentProblem(name, bot, asker) === null
    )
  })
