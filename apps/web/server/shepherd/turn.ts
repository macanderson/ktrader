/**
 * The model's part of a wake: what it is told, the tools that it has, and what came of it.
 * This is the only file of the shepherd that knows `@ktrader/agent`.
 */
import { catalog, type Offer } from "@ktrader/agent/models"
import {
  type AskModel,
  ModelError,
  openRouter,
} from "@ktrader/agent/openrouter"
import { connectStella, type Stella, StellaError } from "@ktrader/agent/stella"
import { runTurn, type Tool, type ToolAnswer } from "@ktrader/agent/turn"
import { listAll } from "@ktrader/capabilities/registry"

import { agentSettings } from "../agent/settings"
import type { Asker } from "../capabilities/invoke"
import { logError } from "../log"

import { askCapability } from "./ask"
import { INSTRUCTIONS } from "./instructions"
import type { AskedTool, ShepherdWake } from "./store"
import type { WakeProblem } from "./wake"

/** What a model made of a wake. */
export interface Thought {
  /** Null when it came to none. */
  report: string | null
  /** Why it did not end well. Null when it did. */
  problem: WakeProblem | null
  asked: AskedTool[]
  /** An answer that was cut off is not in it: nobody tells its price. */
  costUsd: number
  models: string[]
}

export interface Limits {
  limitUsd: number
  /** From then on it only writes its report. */
  reportFromTs: number
  /** Ends it, whatever it is at. */
  signal: AbortSignal
}

/** Never fails: what went wrong is its `problem`. */
export type Think = (
  wake: ShepherdWake,
  asker: Asker,
  limits: Limits
) => Promise<Thought>

export interface Model {
  stella: Stella
  ask: AskModel
  offers(): Promise<readonly Offer[]>
}

const TOOLS: readonly Tool[] = listAll()
  // Nobody looks on while it is awake, so there is nobody to draw for.
  .filter(({ name }) => name !== "chart_draw")
  .map(({ name, description, input, effect }) => ({
    name,
    description,
    input,
    readOnly: effect === "read",
  }))

const TIME_IS_UP =
  "The time of this wake is nearly over, so nothing more is read or changed. Write your report now."

const NEW_YORK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  dateStyle: "full",
  timeStyle: "short",
})
const MINUTE = 60_000

/** The message that wakes it: why, how long it has, and how everything stands. */
export function wakingMessage(
  { why: { day, alarms }, tries, startedTs, brief }: ShepherdWake,
  { limitUsd, reportFromTs }: Pick<Limits, "limitUsd" | "reportFromTs">,
  now: number
): string {
  const reasons = [
    ...(day === null ? [] : ["for the day"]),
    ...(alarms.length === 0
      ? []
      : [
          `for ${alarms.length === 1 ? "an alarm" : `${alarms.length} alarms`} of the watch`,
        ]),
  ]
  const minutes = Math.max(1, Math.floor((reportFromTs - now) / MINUTE))
  return [
    `You wake ${reasons.join(" and ")}. It is ${NEW_YORK.format(startedTs)} in New York.`,
    ...(tries > 1
      ? [
          `This is try ${tries}: the last one came to no report. approvals_list says what it had changed by then.`,
        ]
      : []),
    `You have about ${minutes} minutes and $${limitUsd} for this wake.`,
    ...alarms.map(
      ({ ts, title, text }) =>
        `\nAlarm, ${NEW_YORK.format(ts)}: ${title}. ${text}`
    ),
    "\nThe brief, read a moment ago:",
    ...brief.map(
      ({ capability, input, ok, text }) =>
        `\n## ${capability} ${JSON.stringify(input)}\n${ok ? text : `It could not be read. ${text}`}`
    ),
  ].join("\n")
}

export const thinkWith =
  ({ stella, ask, offers }: Model): Think =>
  async (wake, asker, limits) => {
    const { limitUsd, reportFromTs, signal } = limits
    const asked: AskedTool[] = []
    const models = new Set<string>()
    let costUsd = 0
    const over = (rest: Pick<Thought, "report" | "problem">): Thought => ({
      ...rest,
      asked,
      costUsd,
      models: [...models],
    })
    const failed = (text: string, again = true): Thought =>
      over({ report: null, problem: { text, again } })

    async function callTool(name: string, input: unknown): Promise<ToolAnswer> {
      if (asker.tools.now() >= reportFromTs)
        return { ok: false, text: TIME_IS_UP }
      const one: AskedTool = { capability: name, input, ok: false }
      asked.push(one)
      const told = await askCapability(name, input, asker)
      one.ok = told.ok
      return told
    }

    try {
      const end = await runTurn({
        stella,
        // Counted here as well, because a turn that fails does not say what it has spent.
        ask: async (model, request, parts) => {
          const result = await ask(model, request, parts)
          costUsd += result.cost_usd
          models.add(model)
          return result
        },
        offers: await offers(),
        // It decides about real money with nobody looking on, so it gets the best there is.
        grade: 3,
        messages: [
          { role: "system", content: INSTRUCTIONS },
          {
            role: "user",
            content: wakingMessage(wake, limits, asker.tools.now()),
          },
        ],
        tools: TOOLS,
        callTool,
        emit: () => undefined,
        signal,
        limitUsd,
      })
      if (end.ok && end.text.trim() !== "")
        return over({ report: end.text, problem: null })
      // The next try would only spend as much again.
      return costUsd >= limitUsd
        ? failed(
            "The shepherd spent what a wake may cost before it came to its report. Raise SHEPHERD_WAKE_LIMIT_USD and deploy again.",
            false
          )
        : failed(`The shepherd came to no report. ${end.text}`)
    } catch (error) {
      if (signal.aborted)
        return failed("The shepherd ran out of time before its report.")
      logError("letting the shepherd think", error)
      return failed(
        error instanceof StellaError || error instanceof ModelError
          ? error.message
          : "The shepherd stopped in the middle, before its report."
      )
    }
  }

/** With the engine and the models of the agent in the app. */
export const think: Think = async (wake, asker, limits) => {
  const read = agentSettings(asker.tools.env)
  if (!read.ok)
    return {
      ...{ report: null, asked: [], costUsd: 0, models: [] },
      problem: { text: read.problem, again: true },
    }
  const { stellaUrl, stellaToken, openRouterKey, candidates } = read.settings
  return thinkWith({
    stella: connectStella({ url: stellaUrl, token: stellaToken }),
    ask: openRouter({ key: openRouterKey }),
    offers: catalog(candidates, { now: asker.tools.now }),
  })(wake, asker, limits)
}
