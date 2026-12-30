/**
 * Every change that an agent made or asked for, as a list and the steps an entry can take.
 * Pure: the time and the ids come from outside, and `apps/web/server/capabilities` stores
 * the list. A change that needs the owner's yes waits here for it. Any other is written
 * down the same way and taken on by the agent itself, so `answeredBy` stays null.
 *
 * waiting -> running -> done | failed
 *         -> declined | replaced          (`expired` is a waiting one whose time is up)
 *
 * An entry is claimed before anything runs and can be claimed once. When the process dies
 * in between it stays `running`: nobody knows then whether it happened, so it never runs again.
 */
import { z } from "zod"

import {
  CAPABILITIES,
  type CapabilityName,
  isCapabilityName,
  MOST_STRATEGIES,
} from "./registry"

/** How long the owner has to answer. Prices and bots move on. */
export const ANSWER_WITHIN_MS = 10 * 60_000
const MOST_KEPT = 100
/** A request about several strategies has four lines for each (`planDetails` in the web app), and some about the whole. */
const MOST_DETAILS = 5 * MOST_STRATEGIES + 50

const text = z.string().max(4_000)
/** One line can name all strategies of a bot with all of their markets. */
const value = z.string().max(100_000)
const moment = z.int().min(0)

const approval = z.strictObject({
  id: z.string().min(1).max(100),
  capability: z.string().refine(isCapabilityName),
  /** What was asked for, as it passed the capability's own check. */
  input: z.record(z.string(), z.unknown()),
  /** What will happen, in one sentence. */
  summary: text,
  /** What it rests on. When any of this has changed by the time of the yes, it is asked anew. */
  details: z.array(z.strictObject({ label: text, value })).max(MOST_DETAILS),
  via: z.enum(["app", "mcp", "cli", "http"]),
  /** The conversation in the app that it came from. Null for the other ways. */
  conversation: z.string().max(100).nullable(),
  askedTs: moment,
  state: z.enum([
    "waiting",
    "running",
    "done",
    "failed",
    "declined",
    "replaced",
  ]),
  /** How the owner answered: a click, or their own words in the conversation. Null while it waits, and for a change that needed no answer. */
  answeredBy: z.enum(["button", "words"]).nullable(),
  answeredTs: moment.nullable(),
  /** Who took it on: made up anew for each attempt, so two at once cannot both have it. */
  claim: z.string().max(100).nullable(),
  /** What came of it, for the owner. */
  outcome: text.nullable(),
})
export type Approval = Omit<z.infer<typeof approval>, "capability"> & {
  capability: CapabilityName
}
export type Approvals = readonly Approval[]
export type AnsweredBy = NonNullable<Approval["answeredBy"]>

/** The stored list, or null when it is damaged. */
export function parseApprovals(saved: unknown): Approvals | null {
  const read = z.array(approval).max(MOST_KEPT).safeParse(saved)
  return read.success ? read.data : null
}

/** Its state for a person: one that nobody answered in time is over. */
export const stateAt = (
  { state, askedTs }: Pick<Approval, "state" | "askedTs">,
  now: number
): Approval["state"] | "expired" =>
  state === "waiting" && now - askedTs >= ANSWER_WITHIN_MS ? "expired" : state

/** What two requests must share for the newer one to take the place of the older. */
const subjectOf = ({
  capability,
  conversation,
  via,
  input,
}: Pick<Approval, "capability" | "conversation" | "via" | "input">): string =>
  JSON.stringify([
    capability,
    via,
    conversation,
    ...["side", "ticker", "contract", "ruleId", "clientId", "job"].map(
      (key) => input[key] ?? null
    ),
  ])

export type Asked = Pick<
  Approval,
  | "id"
  | "capability"
  | "input"
  | "summary"
  | "details"
  | "via"
  | "conversation"
  | "askedTs"
>

/** Adds a request. An older one about the same thing in the same conversation no longer waits. */
export function ask(approvals: Approvals, asked: Asked): Approvals {
  // The same change can be made twice when an answer of the store got lost.
  if (approvals.some(({ id }) => id === asked.id)) return approvals
  const subject = subjectOf(asked)
  const older = approvals.map((one) =>
    one.state === "waiting" && subjectOf(one) === subject
      ? { ...one, state: "replaced" as const }
      : one
  )
  return [
    ...older.slice(1 - MOST_KEPT),
    {
      ...asked,
      state: "waiting",
      answeredBy: null,
      answeredTs: null,
      claim: null,
      outcome: null,
    },
  ]
}

const change = (
  approvals: Approvals,
  id: string,
  next: Partial<Approval>
): Approvals =>
  approvals.map((one) => (one.id === id ? { ...one, ...next } : one))

/** Takes a request on, for whoever made up `claim`. `by` is null for a change that needs no answer. Null when it does not wait any more. */
export function take(
  approvals: Approvals,
  id: string,
  { claim, by, now }: { claim: string; by: AnsweredBy | null; now: number }
): Approvals | null {
  const one = approvals.find((each) => each.id === id)
  if (!one) return null
  if (one.claim === claim) return approvals
  if (stateAt(one, now) !== "waiting") return null
  return change(approvals, id, {
    state: "running",
    claim,
    answeredBy: by,
    answeredTs: now,
  })
}

/** Writes down what came of it. Only whoever took it on can. */
export const settle = (
  approvals: Approvals,
  id: string,
  { claim, ok, outcome }: { claim: string; ok: boolean; outcome: string }
): Approvals =>
  approvals.some((one) => one.id === id && one.claim === claim)
    ? change(approvals, id, {
        state: ok ? "done" : "failed",
        outcome: outcome.slice(0, 4_000),
      })
    : approvals

/** The owner said no. Null when it does not wait any more. */
export function decline(
  approvals: Approvals,
  id: string,
  { by, now }: { by: AnsweredBy; now: number }
): Approvals | null {
  const one = approvals.find((each) => each.id === id)
  if (!one || stateAt(one, now) !== "waiting") return null
  return change(approvals, id, {
    state: "declined",
    answeredBy: by,
    answeredTs: now,
  })
}

/** What a client is shown of a request. The input and the claim stay on the server. */
export interface ApprovalCard {
  id: string
  title: string
  summary: string
  details: { label: string; value: string }[]
  via: Approval["via"]
  askedTs: number
  endsTs: number
  state: Approval["state"] | "expired"
  /** Whether an agent made the change itself, without a yes. */
  byAgent: boolean
  outcome: string | null
}

export const cardOf = (one: Approval, now: number): ApprovalCard => ({
  id: one.id,
  title: CAPABILITIES[one.capability].title,
  summary: one.summary,
  details: one.details,
  via: one.via,
  askedTs: one.askedTs,
  endsTs: one.askedTs + ANSWER_WITHIN_MS,
  state: stateAt(one, now),
  byAgent:
    one.answeredBy === null &&
    ["running", "done", "failed"].includes(one.state),
  outcome: one.outcome,
})
