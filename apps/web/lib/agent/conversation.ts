/**
 * What the panel and the server say to each other. Types and checks only, so this file is
 * at home on both sides. The conversation itself lives in the browser and is sent along.
 */
import type { ApprovalCard } from "@ktrader/capabilities/approval"
import type { Chart } from "@ktrader/capabilities/chart"

export interface Said {
  /** `event`: what the owner approved or declined, and what came of it. */
  role: "user" | "agent" | "event"
  text: string
}

export interface TurnAsked {
  /** Made up by the browser when the conversation begins. */
  conversation: string
  message: string
  /** What was said before, oldest first. */
  history: Said[]
  /** The cards that the owner has in front of them and that wait for an answer. */
  shown: string[]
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
  /** A request for approval, new or with another state. */
  | { type: "approval"; approval: ApprovalCard }
  /** Something for the history that the owner sees on the card already. */
  | { type: "event"; text: string }
  | {
      type: "end"
      ok: boolean
      /** The whole reply, or why there is none. */
      text: string
      costUsd: number
      models: string[]
    }

export const LONGEST_MESSAGE = 4_000
export const LONGEST_SAID = 12_000
export const MOST_SAID = 40

/** What came of a card, for the history. The model reads it as ktrader's own words. */
export function eventOf({
  state,
  summary,
  outcome,
}: Pick<ApprovalCard, "state" | "summary" | "outcome">): string {
  if (state === "declined") return `The owner declined: "${summary}"`
  const came =
    state === "done" ? "It was carried out." : "It was not carried out."
  return `The owner approved: "${summary}" ${came} ${outcome ?? ""}`.trim()
}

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
  const { conversation, message, history, shown } = value as Record<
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
    Array.isArray(shown) &&
    shown.length <= 20 &&
    shown.every((id) => isText(id, 100))
  )
}
