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
import type { ArtifactCard } from "@ktrader/capabilities/artifact"
import type { Chart } from "@ktrader/capabilities/chart"
import { chartSummary } from "@ktrader/capabilities/chart-summary"
import {
  CAPABILITIES,
  type CapabilityName,
  isCapabilityName,
  isChange,
} from "@ktrader/capabilities/registry"
import type { Viewer } from "@ktrader/db"

import type { AskedWords } from "../capabilities/asked-words"
import type { Context } from "../capabilities/handler"
import { forModel, invoke } from "../capabilities/invoke"
import { listFor } from "../capabilities/may-call"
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
import { openRoom, openThoughts, shownOf } from "./shown"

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

const ASKING: Tool = {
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
}

/** After any other call an answer changes no user any more: `asked-words.ts`. */
const KEEPS_TO_USERS: ReadonlySet<string> = new Set<CapabilityName>([
  "users_list",
  "user_add",
  "user_invite_again",
  "user_rename",
  "user_switch_off",
  "user_switch_on",
])

/** What the agent of this tenant may use. `invoke` refuses it all the others. */
const toolsOf = (viewer: Viewer): readonly Tool[] => [
  ...listFor({ viewer, via: "app" }).map(
    ({ name, description, input, effect }) => ({
      name,
      description,
      input,
      readOnly: effect === "read",
    })
  ),
  ASKING,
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
  { stella, askers, purse, book, soFar, send: sendNow, signal }: Parts
): Promise<void> {
  const room = openRoom()
  const thoughts = openThoughts((text) => {
    if (room.isFull) return
    room.take(text)
    sendNow({ type: "thinking", text })
  })
  const send = (event: TurnSent): void => {
    thoughts.end()
    sendNow(event)
  }
  /** Whoever goes on with an answer does not know what the run before had read. */
  const words: AskedWords = {
    said: [
      asked.message,
      ...asked.history
        .filter(({ role }) => role === "user")
        .slice(-1)
        .map(({ text }) => text),
    ],
    hasRead: soFar !== null,
  }
  const asker = {
    ...context,
    web: openVisit(purse, [
      asked.message,
      ...asked.history.flatMap(({ role, text }) =>
        role === "user" ? [text] : []
      ),
    ]),
    words,
    via: "app",
    conversation: asked.conversation,
    onReport: (report: ArtifactCard) => send({ type: "report", report }),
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
    // Before the answer comes: another call of the same step may be on its way.
    if (!KEEPS_TO_USERS.has(name)) words.hasRead = true
    const answer = await call(name, input, over)
    if (answer.isUnknown) unknown.add(id)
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
      const shown =
        name === "chart_draw"
          ? chartSummary(outcome.value as Chart)
          : outcome.value
      const { json, isCut } = shownOf(shown, room.letters)
      if (isCut) cut.add(json)
      return { ok: true, text: forModel(name, outcome), shown: json }
    } catch (error) {
      logError(`answering the agent's ${name}`, error)
      const text = "The storage or Kalshi did not answer."
      return isCapabilityName(name) && isChange(name)
        ? { ok: false, text: `${text} ${LOOK_FIRST}`, isUnknown: true }
        : { ok: false, text }
    }
  }

  /** When each call of a tool began, by its id. */
  const began = new Map<string, number>()
  /** The calls that broke off in the middle, by their id. */
  const unknown = new Set<string>()
  /** The outputs that are shown in part. */
  const cut = new Set<string>()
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
        tools: toolsOf(context.viewer),
        callTool,
        emit(event) {
          if (event.type === "tool") {
            const { id, name, state } = event
            // The question itself is shown.
            if (name === ASK_OWNER) return
            const step = {
              type: "tool",
              id,
              title: titles(name),
              state,
            } as const
            const now = context.tools.now()
            if (event.state === "started") {
              began.set(id, now)
              const isChange =
                isCapabilityName(name) && CAPABILITIES[name].effect !== "read"
              const { json } = shownOf(event.input, room.letters)
              room.take(json)
              send({
                ...step,
                input: json,
                ...(isChange && { isChange }),
              })
              return
            }
            const { text, shown = shownOf(text, room.letters).json } =
              event.answer
            room.take(shown)
            send({
              ...step,
              ...(unknown.has(id) && { state: "unknown" }),
              output: shown,
              ...(cut.has(shown) && { isCut: true }),
              ms: now - (began.get(id) ?? now),
            })
          } else if (event.type === "thinking") thoughts.add(event.text)
          else send(event)
        },
        showsThinking: true,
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
            : "K Agent stopped in the middle. What it did until then is above.",
        costUsd: 0,
        models: [],
      }),
    })
  }
}
