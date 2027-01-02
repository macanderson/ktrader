/**
 * What the panel and the server say to each other. Types and checks only, so this file is
 * at home on both sides. The conversation itself lives in the browser and is sent along.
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
  message: string
  /** What was said before, oldest first. */
  history: Said[]
  /** Picked below the message, which only Anthropic's API offers. Left out: what the settings say. */
  model?: string
  effort?: Effort
}

/** One call of a tool. What is optional is missing in a conversation from before it was sent. */
export interface ToolStep {
  id: string
  title: string
  state: "started" | "done" | "failed"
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

export type TurnSent =
  /** A new answer begins. The text of this step so far is replaced when `again`. */
  | { type: "answer"; again: boolean }
  | { type: "text"; text: string }
  /** More of what the model thinks before it answers. Only some providers give that out. */
  | { type: "thinking"; text: string }
  | ({ type: "tool" } & ToolStep)
  | { type: "chart"; chart: Chart }
  /** A change that the agent made. */
  | { type: "approval"; approval: ApprovalCard }
  | {
      type: "end"
      ok: boolean
      /** The whole reply, or why there is none. */
      text: string
      /** Null when the provider does not say it. */
      costUsd: number | null
      models: string[]
    }

export const LONGEST_MESSAGE = 4_000
export const LONGEST_SAID = 12_000
export const MOST_SAID = 40

const isText = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.length <= most

const isSaid = (value: unknown): value is Said => {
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
