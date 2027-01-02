/**
 * The model's part of a wake: what it is told, the tools that it has, and what came of it.
 * This is the only file of the shepherd that knows `@ktrader/agent`.
 */
import { ModelError } from "@ktrader/agent/answer"
import { openPurse } from "@ktrader/agent/purse"
import { connectStella, type Stella, StellaError } from "@ktrader/agent/stella"
import {
  type ModelAsker,
  MOST_STEPS,
  runTurn,
  type Tool,
  type ToolAnswer,
} from "@ktrader/agent/turn"
import { listAll } from "@ktrader/capabilities/registry"
import type { Clock } from "@ktrader/live/clock"
import { abortAt } from "@ktrader/live/jobs/report"

import { askersOf, connectAgent } from "../agent/provider"
import { agentSettings } from "../agent/settings"
import { no } from "../capabilities/handler"
import type { Asker } from "../capabilities/invoke"
import { logError } from "../log"

import { askCapability } from "./ask"
import { INSTRUCTIONS, isReport, RESEARCH, TICKET } from "./instructions"
import type { AskedTool, ShepherdWake } from "./store"
import type { WakeProblem } from "./wake"

/** What a model made of a wake. */
export interface Thought {
  /** Null when it came to none. */
  report: string | null
  /** Why it did not end well. Null when it did. */
  problem: WakeProblem | null
  asked: AskedTool[]
  /** `Purse.costUsd` and `Purse.spentUsd`: what it cost, null when nobody knows, and what counted against the limit. */
  costUsd: number | null
  countedUsd: number
  models: string[]
}

export interface Limits {
  limitUsd: number
  clock: Clock
  /** From then on only the report is left to write. Whatever still works is not waited for. */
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
  /** Made anew for each wake. */
  askers: readonly [ModelAsker, ...ModelAsker[]]
}

/**
 * Nobody looks on while it is awake, so there is nobody to draw for, and the library holds what the
 * owner asked for: its own report has a page of its own. The open web stays with the
 * chat, where the owner reads along, and so do GitHub issues, where strangers can write: `runTurn`
 * refuses a tool that is not on the list.
 */
const NOT_FOR_IT: readonly string[] = [
  "chart_draw",
  "artifact_create",
  "artifact_revise",
  "artifact_list",
  "artifact_read",
  "artifact_rename",
  "artifact_delete",
  "statement_save",
  "statement_entries_add",
  "statement_entry_remove",
  "web_search",
  "web_read",
  "issues_list",
  "issue_read",
  "issue_create",
  "issue_update",
  "issue_comment",
  // `askedProblem` refuses it these anyway: nobody has asked.
  "user_add",
  "user_invite_again",
  "user_rename",
  "user_switch_off",
  "user_switch_on",
]

const TOOLS: readonly Tool[] = listAll()
  .filter(({ name }) => !NOT_FOR_IT.includes(name))
  .map(({ name, description, input, effect }) => ({
    name,
    description,
    input,
    readOnly: effect === "read",
  }))

/**
 * The money that is kept for the report: this share of the limit, or so many answers like the
 * dearest one so far when that is more. A wake that ends without a report has cost as much
 * and told nobody anything.
 */
const REPORT_KEEPS = { share: 0.25, answers: 2 }
/** The answers at the end of a turn that are for the report. The first may still ask for a tool, and one is spare. */
const REPORT_ANSWERS = 3
/** So many times in a wake the model can ask for tools, for as many at once as it wants. */
export const ROUNDS = MOST_STEPS - REPORT_ANSWERS

const NEW_YORK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  dateStyle: "full",
  timeStyle: "short",
})
const MINUTE = 60_000

const WRITE_NOW = "Write your report now."

/** The message that wakes it: why, how long it has, and how everything stands. */
export function wakingMessage(
  {
    why: { day, alarms, research, ticket },
    tries,
    startedTs,
    brief,
  }: ShepherdWake,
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
    ...(research === undefined ? [] : ["for research"]),
    ...(ticket === undefined ? [] : ["for a ticket of the factory"]),
  ]
  const minutes = Math.max(1, Math.floor((reportFromTs - now) / MINUTE))
  return [
    `You wake ${reasons.join(" and ")}. It is ${NEW_YORK.format(startedTs)} in New York.`,
    ...(tries > 1
      ? [
          `This is try ${tries}: the last one came to no report. approvals_list says what it had changed by then.`,
        ]
      : []),
    `You have about ${minutes} minutes, $${limitUsd} and ${ROUNDS} rounds of calls for this wake. When one of them is nearly used up, every tool answers that your report is due.`,
    ...alarms.map(
      ({ ts, title, text }) =>
        `\nAlarm, ${NEW_YORK.format(ts)}: ${title}. ${text}`
    ),
    ...(research === undefined ? [] : [`\n${RESEARCH}`]),
    ...(ticket === undefined ? [] : [`\n${TICKET}`]),
    ...(brief.length === 0 ? [] : ["\nThe brief, read a moment ago:"]),
    ...brief.map(
      ({ capability, input, ok, text }) =>
        `\n## ${capability} ${JSON.stringify(input)}\n${ok ? text : `It could not be read. ${text}`}`
    ),
  ].join("\n")
}

export const thinkWith =
  ({ stella, askers }: Model): Think =>
  async (wake, asker, limits) => {
    const { limitUsd, clock, reportFromTs, signal } = limits
    const purse = openPurse(limitUsd)
    const [first, ...others] = askers
    const asked: AskedTool[] = []
    const models = new Set<string>()
    let answers = 0
    let wasCut = false
    const counted = ({ provider, ask }: ModelAsker): ModelAsker => ({
      provider,
      async ask(request, on) {
        const answer = await ask(request, on)
        answers++
        models.add(provider.model)
        wasCut = answer.finish_reason === "length"
        return answer
      },
    })
    const over = (rest: Pick<Thought, "report" | "problem">): Thought => ({
      ...rest,
      asked,
      costUsd: purse.costUsd,
      countedUsd: purse.spentUsd,
      models: [...models],
    })
    const failed = (text: string, again = true): Thought =>
      over({ report: null, problem: { text, again } })

    const reportIsDue = abortAt(clock, reportFromTs, signal)
    const late = new Promise<ToolAnswer>((resolve) =>
      reportIsDue.signal.addEventListener("abort", () =>
        resolve({
          ok: false,
          text: `The time of this wake is nearly used up, and this is still at work. If it is a change, approvals_list says later what came of it. ${WRITE_NOW}`,
        })
      )
    )

    /** What is nearly used up. Null while there is enough of everything. */
    const scarce = (): string | null =>
      reportIsDue.signal.aborted
        ? "The time"
        : limitUsd - purse.spentUsd <
            Math.max(
              limitUsd * REPORT_KEEPS.share,
              purse.dearestUsd * REPORT_KEEPS.answers
            )
          ? "The money"
          : answers > ROUNDS
            ? "The number of calls"
            : null

    async function callTool(
      name: string,
      input: unknown,
      turnIsOver: AbortSignal
    ): Promise<ToolAnswer> {
      const used = scarce()
      if (used !== null)
        return {
          ok: false,
          text: `${used} of this wake is nearly used up, so nothing more is read or changed. ${WRITE_NOW}`,
        }
      const one: AskedTool = { capability: name, input, ok: false }
      asked.push(one)
      const told = await Promise.race([
        askCapability(name, input, {
          ...asker,
          over: AbortSignal.any([turnIsOver, reportIsDue.signal]),
        }),
        late,
      ])
      one.ok = told.ok
      return told
    }

    try {
      const end = await runTurn({
        stella,
        askers: [counted(first), ...others.map(counted)],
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
        purse,
      })
      if (end.ok && isReport(end.text))
        return over({
          report: end.text,
          problem: wasCut
            ? {
                text: "The report breaks off in the middle, because the model wrote more than it may in one answer.",
                again: false,
              }
            : null,
        })
      // The next try would only spend as much again.
      return purse.spentUsd >= limitUsd
        ? failed(
            "The shepherd spent what a wake may cost before it came to its report. Raise SHEPHERD_WAKE_LIMIT_USD and deploy again.",
            false
          )
        : failed(
            `The shepherd came to no report. ${end.ok ? `Its last words were: ${end.text.trim() || "none"}` : end.text}`
          )
    } catch (error) {
      if (signal.aborted)
        return failed("The shepherd ran out of time before its report.")
      logError("letting the shepherd think", error)
      return failed(
        error instanceof StellaError || error instanceof ModelError
          ? error.message
          : "The shepherd stopped in the middle, before its report."
      )
    } finally {
      reportIsDue.cancel()
    }
  }

/** With the engine of the agent in the app, and with the keys, models and efforts that are set for it. */
export const think: Think = async (wake, asker, limits) => {
  const nothing = (text: string): Thought => ({
    ...{ report: null, asked: [], costUsd: 0, countedUsd: 0, models: [] },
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
    askers: askersOf(connected.value, { ...tools, viewer }),
  })(wake, asker, limits)
}
