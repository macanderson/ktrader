/**
 * Asks `callProblem` of `@ktrader/core/platform/capability`, the one rule for who may use a
 * capability, on every way in. The agent of the app, an MCP client and the command line are
 * agents. Only somebody signed in to the web app is a person.
 */
import { CAPABILITIES } from "@ktrader/capabilities/registry"
import type { CapabilityName, ReaderName } from "@ktrader/capabilities/registry"
import type { ApprovalCard } from "@ktrader/capabilities/approval"
import {
  callProblem,
  type Capability,
  type CapabilityCall,
  type Mandate,
} from "@ktrader/core/platform/capability"
import type { Viewer } from "@ktrader/db"

import type { Answer } from "../http"

import { no } from "./handler"

/**
 * What the owner lets every program that they connected do without asking: look, and run a
 * backtest. Each name stands here by hand, so a new capability is not covered until
 * somebody adds it. `may-call.test.ts` refuses one that changes something.
 */
export const WITHOUT_ASKING: readonly ReaderName[] = [
  "markets_list",
  "market_read",
  "coin_history",
  "signals_now",
  "flow_history",
  "news_read",
  "chart_draw",
  "journal_read",
  "lab_read",
  "watch_read",
  "strategies_list",
  "strategy_read",
  "backtest_setup",
  "backtest_run",
  "candidates_list",
  "accounts_read",
  "bot_status",
  "bot_history",
  "bot_activity",
  "settings_read",
  "system_health",
  "kalshi_check",
  "approvals_list",
]

type Via = ApprovalCard["via"]

const mandateFor = (viewer: Viewer, via: Via): Mandate => ({
  id: `reads-${via}`,
  accountId: viewer.userId,
  agentId: via,
  givenBy: viewer.userId,
  purpose: "Answer the owner's questions and run the backtests they ask for.",
  capabilities: WITHOUT_ASKING,
  bots: ["real", "paper"],
  ranges: {},
  fromTs: 0,
  untilTs: null,
  endedTs: null,
})

/** A contract as core's rule reads it. It has no measures: every number that would be set is shown to the owner first. */
export const declared = (name: CapabilityName): Capability => {
  const { title, effect, input } = CAPABILITIES[name]
  return {
    id: name,
    title,
    effect,
    measures: [],
    onBot: "shape" in input && "side" in input.shape,
  }
}

const callOf = (
  { onBot }: Capability,
  input: Readonly<Record<string, unknown>>,
  viewer: Viewer
): CapabilityCall => ({
  accountId: viewer.userId,
  bot: onBot
    ? { id: String(input.side), realMoney: input.side !== "paper" }
    : null,
  values: {},
  before: {},
})

/** Why a program may not do this at once, or may not ask for it. Null when it may. */
export function agentProblem(
  name: CapabilityName,
  input: Readonly<Record<string, unknown>>,
  {
    viewer,
    via,
    now,
    asking,
  }: { viewer: Viewer; via: Via; now: number; asking: boolean }
): Answer<never> | null {
  const capability = declared(name)
  const problem = callProblem(
    { kind: "agent", accountId: viewer.userId, agentId: via },
    asking ? { ...capability, effect: "ask" } : capability,
    callOf(capability, input, viewer),
    [mandateFor(viewer, via)],
    now
  )
  return problem && no(403, problem.code, problem.reason)
}

/** The same for the signed-in person who said yes. */
export function personProblem(
  name: CapabilityName,
  input: Readonly<Record<string, unknown>>,
  { viewer, now }: { viewer: Viewer; now: number }
): string | null {
  const capability = declared(name)
  return (
    callProblem(
      { kind: "person", accountId: viewer.userId, userId: viewer.userId },
      capability,
      callOf(capability, input, viewer),
      [],
      now
    )?.reason ?? null
  )
}
