/** The agent of this deployment: what the routes and the sweep work answers out with. */
import { connectStella } from "@ktrader/agent/stella"
import type { Viewer } from "@ktrader/db"

import { no, yes } from "../capabilities/handler"
import { openTools } from "../capabilities/tools"
import { logError } from "../log"
import { getDeadline, stopping } from "../running"

import { type AnswerKey, chatsOf } from "./chats"
import { askersOf, connectAgent } from "./provider"
import { runAnswer, type Runner } from "./run"
import { agentSettings } from "./settings"

export function deployedRunner(viewer: Viewer): Runner {
  const tools = openTools(viewer)
  const cutOffTs = getDeadline()?.getTime()
  return {
    tools,
    viewer,
    stopping: stopping(),
    ...(cutOffTs !== undefined && { cutOffTs }),
    async connect(picked) {
      const read = agentSettings(process.env)
      if (!read.ok) return no(503, "agent_off", read.problem)
      const { stellaUrl: url, stellaToken: token, limitUsd } = read.settings
      const connected = await connectAgent({ ...tools, viewer }, picked)
      if (!connected.ok) return connected
      return yes({
        stella: connectStella({ url, token }),
        askers: askersOf(connected.value, { ...tools, viewer }),
        limitUsd,
      })
    },
  }
}

/** Works on an answer after the request that asked for it is gone. Does nothing when somebody else does. */
export function goOn(key: AnswerKey, runner: Runner): void {
  runner.tools.waitUntil(
    runAnswer(key, runner).catch((error: unknown) =>
      logError("working on an answer of the agent", error)
    )
  )
}

/** Goes on with every answer of this tenant whose server is gone. */
async function sweepAnswers(viewer: Viewer): Promise<void> {
  const runner = deployedRunner(viewer)
  if (runner.stopping.aborted) return
  const chats = chatsOf(runner.tools.store, viewer)
  for (const key of await chats.listRunning()) goOn(key, runner)
}

const SWEEP_MS = 30_000

/**
 * `instrumentation.ts` calls this once on a server of our own and says whose answers they are. On
 * Vercel whoever follows an answer does it.
 */
export function startSweeping(ownerOfThem: () => Promise<Viewer>): void {
  setInterval(() => {
    void ownerOfThem()
      .then(sweepAnswers)
      .catch((error: unknown) =>
        logError("looking for answers that broke off", error)
      )
  }, SWEEP_MS).unref()
}
