/**
 * One message of the owner. The model answers it, with tools that read everything and
 * change what they are told to at once.
 */
import { gradeFor, type Offer } from "@ktrader/agent/models"
import type { AskModel } from "@ktrader/agent/openrouter"
import { ModelError } from "@ktrader/agent/openrouter"
import { type Stella, StellaError } from "@ktrader/agent/stella"
import { runTurn, type Tool, type ToolAnswer } from "@ktrader/agent/turn"
import type { Message } from "@ktrader/agent/wire"
import type { Chart } from "@ktrader/capabilities/chart"
import {
  CAPABILITIES,
  isCapabilityName,
  listAll,
} from "@ktrader/capabilities/registry"

import type { Context } from "../capabilities/handler"
import { forModel, invoke } from "../capabilities/invoke"
import { logError } from "../log"
import { toJson } from "../secrets"

import type { Said, TurnAsked, TurnSent } from "../../lib/agent/conversation"
import { PROMPT } from "./prompt"

export interface Parts {
  stella: Stella
  ask: AskModel
  offers(): Promise<readonly Offer[]>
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
  { stella, ask, offers, limitUsd, send, signal }: Parts
): Promise<void> {
  const asker = {
    ...context,
    via: "app",
    conversation: asked.conversation,
  } as const

  async function callTool(name: string, input: unknown): Promise<ToolAnswer> {
    try {
      const answer = await invoke(name, input, asker)
      if (!answer.ok)
        return {
          ok: false,
          text: answer.refusal.error,
          misused: answer.refusal.reason === "bad_input",
        }
      const outcome = answer.value
      if (outcome.approval)
        send({ type: "approval", approval: outcome.approval })
      if (name === "chart_draw")
        send({ type: "chart", chart: outcome.value as Chart })
      return { ok: true, text: forModel(name, outcome) }
    } catch (error) {
      logError(`answering the agent's ${name}`, error)
      return { ok: false, text: "The storage or Kalshi did not answer." }
    }
  }

  const titles = (name: string): string =>
    isCapabilityName(name) ? CAPABILITIES[name].title : name
  const time = `It is ${NEW_YORK.format(context.tools.now())} in New York.`
  try {
    const end = await runTurn({
      stella,
      ask,
      offers: await offers(),
      grade: gradeFor(asked.message),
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
          send({ type: "tool", id, title: titles(name), state })
        } else send(event)
      },
      signal,
      limitUsd,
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
