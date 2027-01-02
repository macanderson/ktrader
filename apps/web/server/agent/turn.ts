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
import type { Chart } from "@ktrader/capabilities/chart"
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

export interface Parts {
  stella: Stella
  /** Made anew for each message. */
  askers: readonly [ModelAsker, ...ModelAsker[]]
  limitUsd: number
  send(event: TurnSent): void
  signal: AbortSignal
}

/**
 * The one way in which a conversation gets to wait for the owner (`session-status.ts`). Only the
 * agent in the app has it: nobody reads the question of a program.
 */
const ASK_OWNER = "ask_owner"
const LONGEST_QUESTION = 2_000

const TOOLS: readonly Tool[] = [
  ...listAll().map(({ name, description, input, effect }) => ({
    name,
    description,
    input,
    readOnly: effect === "read",
  })),
  {
    name: ASK_OWNER,
    description:
      "Shows the owner a question and marks this conversation as waiting for the answer. Only for what you cannot go on without. Call it last, and end your answer after it in one sentence without asking again.",
    input: {
      type: "object",
      properties: {
        question: {
          type: "string",
          minLength: 1,
          maxLength: LONGEST_QUESTION,
          description: "The whole question, with the choices there are.",
        },
      },
      required: ["question"],
      additionalProperties: false,
    },
    readOnly: true,
  },
]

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

  let question: string | null = null
  /** A model often says nothing more after a question, which is no answer to Stella. Here it is the end. */
  const unlessAsked = <E extends { ok: boolean; text: string }>(end: E): E =>
    end.ok || question === null || signal.aborted
      ? end
      : { ...end, ok: true, text: question }

  async function callTool(
    name: string,
    input: unknown,
    over: AbortSignal
  ): Promise<ToolAnswer> {
    if (name === ASK_OWNER) {
      const asks = (input ?? {}) as { question?: unknown }
      const text =
        typeof asks.question === "string"
          ? asks.question.trim().slice(0, LONGEST_QUESTION)
          : ""
      if (text === "")
        return { ok: false, text: "question: Write the question." }
      question = text
      send({ type: "question", text })
      return {
        ok: true,
        text: "The owner sees it. End your answer now with one short sentence.",
      }
    }
    try {
      const answer = await invoke(name, input, { ...asker, over })
      if (!answer.ok) return { ok: false, text: answer.refusal.error }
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
    const end = unlessAsked(
      await runTurn({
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
            // The question itself is shown.
            if (name === ASK_OWNER) return
            send({ type: "tool", id, title: titles(name), state })
          } else send(event)
        },
        signal,
        purse,
      })
    )
    const { ok, costUsd, models } = end
    console.log(JSON.stringify({ event: "agent_turn", ok, costUsd, models }))
    send({ type: "end", ...end })
  } catch (error) {
    if (signal.aborted) return
    logError("answering a message to the agent", error)
    send({
      type: "end",
      ...unlessAsked({
        ok: false,
        text:
          error instanceof StellaError || error instanceof ModelError
            ? error.message
            : "The agent stopped in the middle. Send the message again.",
        costUsd: 0,
        models: [],
      }),
    })
  }
}
