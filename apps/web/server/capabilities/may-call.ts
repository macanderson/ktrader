/**
 * Asks `callProblem` of `@ktrader/core/platform/capability`, the one rule for who may use a
 * capability, on every way in. The agent of the app, an MCP client and the command line are
 * agents there, and each may do everything but send money away.
 */
import { CAPABILITIES } from "@ktrader/capabilities/registry"
import type { CapabilityName } from "@ktrader/capabilities/registry"
import type { ApprovalCard } from "@ktrader/capabilities/approval"
import { callProblem, type Capability } from "@ktrader/core/platform/capability"
import { botIdOf, type BotOwner, type Viewer } from "@ktrader/db"

import type { Answer } from "../http"

import { no } from "./handler"

/** A contract as core's rule reads it. */
export const declared = (name: CapabilityName): Capability => {
  const { title, effect, input } = CAPABILITIES[name]
  return {
    id: name,
    title,
    effect,
    onBot: "shape" in input && "bot" in input.shape,
  }
}

/**
 * Why a program may not do this. Null when it may.
 * @param bot The bot that the input names. Null when it names none.
 */
export function agentProblem(
  name: CapabilityName,
  bot: BotOwner | null,
  { viewer, via }: { viewer: Viewer; via: ApprovalCard["via"] }
): Answer<never> | null {
  const capability = declared(name)
  const problem = callProblem(
    { kind: "agent", accountId: viewer.userId, agentId: via },
    capability,
    {
      accountId: viewer.userId,
      bot: bot && { id: botIdOf(bot), realMoney: bot.side === "real" },
    }
  )
  return problem && no(403, problem.code, problem.reason)
}
