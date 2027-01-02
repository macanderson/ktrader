/**
 * One message of the owner. The model answers it, with tools that read everything and
 * change what they are told to at once.
 */
import { ModelError } from "@ktrader/agent/answer"
import { openPurse } from "@ktrader/agent/purse"
import { type Stella, StellaError } from "@ktrader/agent/stella"
import {
  type ModelAsker,
  runTurn,
  type Tool,
  type ToolAnswer,
} from "@ktrader/agent/turn"
import type { Message } from "@ktrader/agent/wire"
import { type Chart, chartSummary } from "@ktrader/capabilities/chart"
import {
  CAPABILITIES,
  isCapabilityName,
  listAll,
} from "@ktrader/capabilities/registry"

import type { Context } from "../capabilities/handler"
import { forModel, invoke } from "../capabilities/invoke"
import { openVisit } from "../capabilities/web"
import { logError } from "../log"
import { toJson } from "../secrets"

import type { Said, TurnAsked, TurnSent } from "../../lib/agent/conversation"
import { PROMPT } from "./prompt"
import { shownOf } from "./shown"

export interface Parts {
  stella: Stella
  /** Made anew for each message. */
  askers: readonly [ModelAsker, ...ModelAsker[]]
  limitUsd: number
  send(event: TurnSent): void
  signal: AbortSignal
}

const TOOLS: readonly Tool[] = listAll().map(
  ({ name, description, input, effect }) => ({
    name,
    description,
    input,
    readOnly: effect === "read",
  })
)

const reported = (text: string): string => `[ktrader: ${text}]`

const messageOf = ({ role, text }: Said): Message =>
  role === "agent"
    ? { role: "assistant", content: text }
    : { role: "user", content: role === "event" ? reported(text) : text }

const NEW_YORK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  dateStyle: "full",
  timeStyle: "short",
})

/** One event of the stream that the page reads. It can hold the words of a provider's error. */
export const eventLine = (event: TurnSent): string =>
  `data: ${toJson(event)}\n\n`

export async function answerMessage(
  asked: TurnAsked,
  context: Context,
  { stella, askers, limitUsd, send, signal }: Parts
): Promise<void> {
  const purse = openPurse(limitUsd)
  const asker = {
    ...context,
    web: openVisit(purse, [
      asked.message,
      ...asked.history.flatMap(({ role, text }) =>
        role === "user" ? [text] : []
      ),
    ]),
    via: "app",
    conversation: asked.conversation,
  } as const

  async function callTool(
    name: string,
    input: unknown,
    over: AbortSignal
  ): Promise<ToolAnswer> {
    try {
      const answer = await invoke(name, input, { ...asker, over })
      if (!answer.ok) return { ok: false, text: answer.refusal.error }
      const outcome = answer.value
      if (outcome.approval)
        send({ type: "approval", approval: outcome.approval })
      if (name === "chart_draw")
        send({ type: "chart", chart: outcome.value as Chart })
      const shown =
        name === "chart_draw"
          ? chartSummary(outcome.value as Chart)
          : outcome.value
      const { json, isCut } = shownOf(shown)
      if (isCut) cut.add(json)
      return { ok: true, text: forModel(name, outcome), shown: json }
    } catch (error) {
      logError(`answering the agent's ${name}`, error)
      return { ok: false, text: "The storage or Kalshi did not answer." }
    }
  }

  /** When each call of a tool began, by its id. */
  const began = new Map<string, number>()
  /** The outputs that are shown in part. */
  const cut = new Set<string>()
  const titles = (name: string): string =>
    isCapabilityName(name) ? CAPABILITIES[name].title : name
  const time = `It is ${NEW_YORK.format(context.tools.now())} in New York.`
  try {
    const end = await runTurn({
      stella,
      askers,
      messages: [
        { role: "system", content: PROMPT },
        ...asked.history.map(messageOf),
        {
          role: "user",
          content: `${asked.message}\n\n${reported(time)}`,
        },
      ],
      tools: TOOLS,
      callTool,
      emit(event) {
        if (event.type === "tool") {
          const { id, name, state } = event
          const step = { type: "tool", id, title: titles(name), state } as const
          const now = context.tools.now()
          if (event.state === "started") {
            began.set(id, now)
            const isChange =
              isCapabilityName(name) && CAPABILITIES[name].effect !== "read"
            send({
              ...step,
              input: shownOf(event.input).json,
              ...(isChange && { isChange }),
            })
            return
          }
          const { text, shown = shownOf(text).json } = event.answer
          send({
            ...step,
            output: shown,
            ...(cut.has(shown) && { isCut: true }),
            ms: now - (began.get(id) ?? now),
          })
        } else send(event)
      },
      showsThinking: true,
      signal,
      purse,
    })
    const { ok, costUsd, models } = end
    console.log(JSON.stringify({ event: "agent_turn", ok, costUsd, models }))
    send({ type: "end", ...end })
  } catch (error) {
    if (signal.aborted) return
    logError("answering a message to the agent", error)
    send({
      type: "end",
      ok: false,
      text:
        error instanceof StellaError || error instanceof ModelError
          ? error.message
          : "The agent stopped in the middle. Send the message again.",
      costUsd: 0,
      models: [],
    })
  }
}
