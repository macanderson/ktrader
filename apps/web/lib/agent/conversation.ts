/**
 * What the panel and the server say to each other. Types and checks only, so this file is
 * at home on both sides. The browser sends the conversation along, and the server keeps it
 * (`server/agent/transcripts.ts`).
 */
import { type Effort, isEffort, isModelName } from "@ktrader/agent/provider"
import type { ApprovalCard } from "@ktrader/capabilities/approval"
import type { Chart } from "@ktrader/capabilities/chart"

export interface Said {
  /** `event`: what happened in between, in ktrader's own words, such as a chart that was drawn. */
  role: "user" | "agent" | "event"
  text: string
}

export interface TurnAsked {
  /** Made up by the browser when the conversation begins. */
  conversation: string
  /** Made up by the browser for this message. A branch names the answer to it with this. */
  id?: string
  message: string
  /** What was said before, oldest first. */
  history: Said[]
  /** Picked below the message, which only Anthropic's API offers. Left out: what the settings say. */
  model?: string
  effort?: Effort
}

export type TurnSent =
  /** A new answer begins. The text of this step so far is replaced when `again`. */
  | { type: "answer"; again: boolean }
  | { type: "text"; text: string }
  | {
      type: "tool"
      id: string
      title: string
      state: "started" | "done" | "failed"
    }
  | { type: "chart"; chart: Chart }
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
      /** The page was closed or somebody pressed Stop. That is no failure. */
      isStopped?: boolean
    }

/** A conversation as the server kept it. */
export interface Transcript {
  id: string
  /** What was said before the server kept it, or in the messages that `before` stands for. */
  before: Said[]
  turns: { id: string; askedTs: number; message: string; events: TurnSent[] }[]
  /** How many older messages were left out of this answer. */
  earlier: number
  /** The conversation that it was branched from. `isThere` is false once that one was deleted. */
  from: { id: string; title: string; isThere: boolean } | null
  /** Whether an answer is being written, here or in another tab. */
  isWorking: boolean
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
  const { conversation, id, message, history, model, effort } = value as Record<
    string,
    unknown
  >
  return (
    (id === undefined || isChatId(id)) &&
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
