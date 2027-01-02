/**
 * One message of the owner. The model answers it, with tools that read everything and
 * change what they are told to at once.
 */
import { ModelError } from "@ktrader/agent/answer"
import type { Purse } from "@ktrader/agent/purse"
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
  isChange,
  listAll,
} from "@ktrader/capabilities/registry"

import type { Context } from "../capabilities/handler"
import { forModel, invoke } from "../capabilities/invoke"
import { openVisit } from "../capabilities/web"
import { logError } from "../log"
import { toJson } from "../secrets"

import {
  type ChatSent,
  type Place,
  placeText,
  type Said,
  type TurnAsked,
  type TurnSent,
} from "../../lib/agent/conversation"
import { PROMPT } from "./prompt"

export interface Parts {
  stella: Stella
  /** Made anew for each message. */
  askers: readonly [ModelAsker, ...ModelAsker[]]
  /** Made anew for each run. */
  purse: Purse
  /** Writes each call down before it is made. */
  book: CallBook
  /** What an earlier run of this answer did, when this one goes on with it. */
  soFar: string | null
  send(event: TurnSent): void
  /** Ends the answer. Nothing is sent after it, and a change that began is carried out first. */
  signal: AbortSignal
}

/** What a tool answered, for the model and for the book. */
export interface Came extends ToolAnswer {
  /** It broke off in the middle, so nobody knows whether the change happened. */
  isUnknown?: boolean
}

export interface CallBook {
  /** Resolves with null once the call is saved and may be made, or with the answer in place of it. */
  begin(call: {
    id: string
    name: string
    input: unknown
    isChange: boolean
  }): Promise<ToolAnswer | null>
  /** What came of it. Never rejects: the call was made. */
  end(id: string, answer: Came): Promise<void>
}

const LOOK_FIRST =
  "It may or may not have happened: look before you ask for it again."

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
export const eventLine = (event: ChatSent, place?: Place): string =>
  `${place ? `id: ${placeText(place)}\n` : ""}data: ${toJson(event)}\n\n`

export async function answerMessage(
  asked: TurnAsked,
  context: Context,
  { stella, askers, purse, book, soFar, send, signal }: Parts
): Promise<void> {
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

  function askOwner(input: unknown): ToolAnswer {
    const asks = (input ?? {}) as { question?: unknown }
    const text =
      typeof asks.question === "string"
        ? asks.question.trim().slice(0, LONGEST_QUESTION)
        : ""
    if (text === "") return { ok: false, text: "question: Write the question." }
    question = text
    send({ type: "question", text })
    return {
      ok: true,
      text: "The owner sees it. End your answer now with one short sentence.",
    }
  }

  async function callTool(
    name: string,
    input: unknown,
    over: AbortSignal,
    id: string
  ): Promise<ToolAnswer> {
    // It reads and changes nothing, so the book has no use for it.
    if (name === ASK_OWNER) return askOwner(input)
    const refused = await book.begin({
      id,
      name,
      input,
      isChange: isCapabilityName(name) && isChange(name),
    })
    if (refused) return refused
    const answer = await call(name, input, over)
    await book.end(id, answer)
    return answer
  }

  async function call(
    name: string,
    input: unknown,
    over: AbortSignal
  ): Promise<Came> {
    try {
      const answer = await invoke(name, input, { ...asker, over })
      if (!answer.ok) {
        const { reason, error: text } = answer.refusal
        return { ok: false, text, isUnknown: reason === "outcome_unknown" }
      }
      const outcome = answer.value
      if (outcome.approval)
        send({ type: "approval", approval: outcome.approval })
      if (name === "chart_draw")
        send({ type: "chart", chart: outcome.value as Chart })
      return { ok: true, text: forModel(name, outcome) }
    } catch (error) {
      logError(`answering the agent's ${name}`, error)
      const text = "The storage or Kalshi did not answer."
      return isCapabilityName(name) && isChange(name)
        ? { ok: false, text: `${text} ${LOOK_FIRST}`, isUnknown: true }
        : { ok: false, text }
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
            content: `${asked.message}\n\n${reported(time)}${soFar === null ? "" : `\n\n${reported(soFar)}`}`,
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
            : "The agent stopped in the middle. What it did until then is above.",
        costUsd: 0,
        models: [],
      }),
    })
  }
}
