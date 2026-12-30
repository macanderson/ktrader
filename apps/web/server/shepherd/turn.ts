/**
 * The model's part of a wake: what it is told, the tools that it has, and what came of it.
 * This is the only file of the shepherd that knows `@ktrader/agent`.
 */
import { type AskModel, ModelError } from "@ktrader/agent/answer"
import { askModel } from "@ktrader/agent/ask"
import type { Provider } from "@ktrader/agent/provider"
import { connectStella, type Stella, StellaError } from "@ktrader/agent/stella"
import { runTurn, type Tool, type ToolAnswer } from "@ktrader/agent/turn"
import { listAll } from "@ktrader/capabilities/registry"

import { connectAgent } from "../agent/provider"
import { agentSettings } from "../agent/settings"
import { no } from "../capabilities/handler"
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
  /**
   * Null when an answer came without its price: then nobody knows the sum. An answer that
   * was cut off is not in it.
   */
  costUsd: number | null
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
  /** Asks the model of `provider`. Made anew for each wake. */
  ask: AskModel
  provider: Provider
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
  ({ stella, ask, provider }: Model): Think =>
  async (wake, asker, limits) => {
    const { limitUsd, reportFromTs, signal } = limits
    const asked: AskedTool[] = []
    let hasAnswered = false
    // Counted here as well, because a turn that fails does not say what it has spent.
    let spentUsd = 0
    let isPriced = true
    const pay = (cost: number | null): void => {
      if (cost === null) isPriced = false
      else spentUsd += cost
    }
    const over = (rest: Pick<Thought, "report" | "problem">): Thought => ({
      ...rest,
      asked,
      costUsd: isPriced ? spentUsd : null,
      models: hasAnswered ? [provider.model] : [],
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
        ask: async (request, on) => {
          try {
            const answer = await ask(request, on)
            pay(answer.costUsd)
            hasAnswered = true
            return answer
          } catch (error) {
            if (error instanceof ModelError) pay(error.cost)
            throw error
          }
        },
        provider,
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
      return spentUsd >= limitUsd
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

/** With the engine of the agent in the app, and with the model and the effort that are set for it. */
export const think: Think = async (wake, asker, limits) => {
  const nothing = (text: string): Thought => ({
    ...{ report: null, asked: [], costUsd: 0, models: [] },
    problem: { text, again: true },
  })
  const { tools, viewer } = asker
  const read = agentSettings(tools.env)
  if (!read.ok) return nothing(read.problem)
  const connected = await connectAgent({ ...tools, viewer }).catch(
    (error: unknown) => {
      logError("reading which model answers for the shepherd", error)
      return no(
        503,
        "no_answer",
        "The storage did not say which model answers for the agent."
      )
    }
  )
  if (!connected.ok) return nothing(connected.refusal.error)
  const { stellaUrl, stellaToken } = read.settings
  return thinkWith({
    stella: connectStella({ url: stellaUrl, token: stellaToken }),
    ask: askModel(connected.value),
    provider: connected.value.provider,
  })(wake, asker, limits)
}
