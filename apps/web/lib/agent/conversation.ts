/**
 * What the panel and the server say to each other. Types and checks only, so this file is
 * at home on both sides. The conversation is kept on the server (`server/agent/chats.ts`), and a
 * page follows it.
 */
import { type Effort, isEffort, isModelName } from "@ktrader/agent/provider"
import type { ApprovalCard } from "@ktrader/capabilities/approval"
import type { ArtifactCard } from "@ktrader/capabilities/artifact"
import type { Chart } from "@ktrader/capabilities/chart"

import type { QueueShown } from "./queue"

export interface Said {
  /** `event`: what happened in between, in ktrader's own words, such as a chart that was drawn. */
  role: "user" | "agent" | "event"
  text: string
}

export interface TurnAsked {
  /** Made up by the browser when the conversation begins. */
  conversation: string
  message: string
  /** What was said before, oldest first. From a page it counts only for a conversation that the server does not have yet. */
  history: Said[]
  /** Picked below the message, which only Anthropic's API offers. Left out: what the settings say. */
  model?: string
  effort?: Effort
}

/** One call of a tool. What is optional is missing in a conversation from before it was sent. */
export interface ToolStep {
  id: string
  title: string
  /** `unknown`: the server died while it ran, and nobody knows what came of it. */
  state: "started" | "done" | "failed" | "unknown"
  /** JSON, without secrets (`server/agent/shown.ts`). It comes with `started`. */
  input?: string
  /** JSON, without secrets: the answer, or why there is none. */
  output?: string
  /** The output was longer than what was sent. */
  isCut?: boolean
  ms?: number
  /** It changes something, so the owner has to see when it fails. */
  isChange?: boolean
}

/** One message, as the page sends it. */
export interface MessageAsked extends TurnAsked {
  /** Made up by the page once for each message, and the same when it is sent again: then it is still one message. */
  id: string
  /**
   * `queued`: written while an answer ran, and it waits for the end of that. `now`: it interrupts.
   * Left out: no answer ran, or Stop was pressed.
   */
  when?: "queued" | "now"
}

export interface StopAsked {
  conversation: string
  /** The `id` of the message whose answer has to stop. */
  turn: string
}

/** A part of an answer. These are saved, in order, and never change afterwards. */
export type TurnSent =
  /** A new answer begins. The text of this step so far is replaced when `again`. */
  | { type: "answer"; again: boolean }
  | { type: "text"; text: string }
  /** More of what the model thinks before it answers, without secrets. Only some providers give that out. */
  | { type: "thinking"; text: string }
  | ({ type: "tool" } & ToolStep)
  /** Something that the owner has to know in the middle of an answer. */
  | { type: "notice"; text: string }
  | { type: "chart"; chart: Chart }
  /** A report that was made or changed: it is in the library. */
  | { type: "report"; report: ArtifactCard }
  /** A change that the agent made. */
  | { type: "approval"; approval: ApprovalCard }
  /** The agent asks the owner something, and the conversation waits for the next message. */
  | { type: "question"; text: string }
  | {
      type: "end"
      ok: boolean
      /** The whole reply, or why there is none. */
      text: string
      /** Null when the provider does not say it. */
      costUsd: number | null
      models: string[]
      /** Somebody pressed Stop. That is no failure. */
      isStopped?: boolean
    }

/** What a page that follows a conversation gets. Those of an answer have a place: see `Place`. */
export type ChatSent =
  | TurnSent
  /** Which conversation it is, for a page that has nothing of it yet. */
  | {
      type: "chat"
      id: string
      before: Said[]
      /** The conversation that it was branched from. */
      from?: { id: string; title: string }
    }
  /** A message of the owner, from this page or another. */
  | { type: "asked"; id: string; text: string }
  /** The messages that wait. It has no place: the newest one counts. */
  | ({ type: "queue" } & QueueShown)
  /** The server has no such conversation. Nothing follows. */
  | { type: "none" }
  /** The page has all that is saved, or the server is still there. */
  | { type: "here" }

/** The newest part of a conversation, for a page that opens it from the list. */
export interface Transcript {
  id: string
  /** What was said before the server kept it. Empty when older messages were left out. */
  before: Said[]
  turns: { id: string; askedTs: number; message: string; events: TurnSent[] }[]
  /** How many older messages were left out. */
  earlier: number
  /** The conversation that it was branched from. `isThere` is false once that one was deleted. */
  from: { id: string; title: string; isThere?: boolean } | null
  /** Where a page follows on from here. An answer without its end still runs. */
  place: Place
}

/**
 * How far a page has read: the number of the message, and how many parts it has of it. The
 * message itself is the first part. Written as "2.14".
 */
export interface Place {
  turn: number
  parts: number
}
export const placeText = ({ turn, parts }: Place): string => `${turn}.${parts}`
export function parsePlace(text: string | null): Place | null {
  const found = /^(\d{1,9})\.(\d{1,9})$/.exec(text ?? "")
  return found && { turn: Number(found[1]), parts: Number(found[2]) }
}

/** It becomes part of the name of a document. */
export const isChatId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][\w-]{0,99}$/.test(value)

export const LONGEST_MESSAGE = 4_000
export const LONGEST_SAID = 12_000
export const MOST_SAID = 40

const isText = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.length <= most

export const isSaid = (value: unknown): value is Said => {
  if (typeof value !== "object" || value === null) return false
  const { role, text } = value as Record<string, unknown>
  return (
    (role === "user" || role === "agent" || role === "event") &&
    isText(text, LONGEST_SAID)
  )
}

export const isTurnAsked = (value: unknown): value is TurnAsked => {
  if (typeof value !== "object" || value === null) return false
  const { conversation, message, history, model, effort } = value as Record<
    string,
    unknown
  >
  return (
    isText(conversation, 100) &&
    conversation !== "" &&
    isText(message, LONGEST_MESSAGE) &&
    message.trim() !== "" &&
    Array.isArray(history) &&
    history.length <= MOST_SAID &&
    history.every(isSaid) &&
    (model === undefined || isModelName(model)) &&
    (effort === undefined || isEffort(effort))
  )
}

export const isMessageAsked = (value: unknown): value is MessageAsked => {
  if (!isTurnAsked(value) || !isChatId(value.conversation)) return false
  const { id, when } = value as Partial<MessageAsked>
  return (
    isChatId(id) && (when === undefined || when === "queued" || when === "now")
  )
}

export const isStopAsked = (value: unknown): value is StopAsked => {
  if (typeof value !== "object" || value === null) return false
  const { conversation, turn } = value as Partial<StopAsked>
  return isChatId(conversation) && isChatId(turn)
}
