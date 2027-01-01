/**
 * Every change that an agent made, as a list and the steps an entry can take. Pure: the
 * time and the ids come from outside, and `apps/web/server/capabilities` stores the list.
 * It is a log and holds nothing up: the agent that writes an entry takes it on at once.
 *
 * waiting -> running -> done | failed    (`expired` is a waiting one that nobody took on)
 *
 * Until 30 December 2026 some changes waited here for the owner's yes, so older entries can
 * be `declined` or `replaced`, or have an `answeredBy`. They stay readable.
 *
 * An entry is claimed before anything runs and can be claimed once. When the process dies
 * in between it stays `running`: nobody knows then whether it happened, so it never runs again.
 *
 * No entry is ever dropped or held up by another one. The older ones that are over move into
 * the record beside the list (`toFile`).
 */
import { z } from "zod"

import { CAPABILITIES, isCapabilityName, MOST_STRATEGIES } from "./registry"

/** An entry that nobody took on by then never happens. Prices and bots move on. */
export const ANSWER_WITHIN_MS = 10 * 60_000
/** This long after it was written down nobody can take an entry on any more, nor still be at work on it. */
export const OVER_AFTER_MS = 60 * 60_000
/** Entries that are over move into the record by this many at once, and at least as many stay on the list. */
export const FILED_AT_ONCE = 10
/** A request about several strategies has four lines for each (`planDetails` in the web app), and some about the whole. */
const MOST_DETAILS = 5 * MOST_STRATEGIES + 50

/** Where an agent comes in. `shepherd` is the one that wakes by itself (`apps/web/server/shepherd`). */
export type WayIn = "app" | "mcp" | "cli" | "http" | "shepherd"

const text = z.string().max(4_000)
/** One line can name all strategies of a bot with all of their markets. */
const value = z.string().max(100_000)
const moment = z.int().min(0)

const approval = z.strictObject({
  id: z.string().min(1).max(100),
  /** Any name is good here: an entry outlives its capability, and one bad entry would close the whole list. */
  capability: z.string().min(1).max(100),
  /** What was asked for, as it passed the capability's own check. */
  input: z.record(z.string(), z.unknown()),
  /** What will happen, in one sentence. */
  summary: text,
  /** What it rests on. When any of this has changed by the time it runs, it does not happen. */
  details: z.array(z.strictObject({ label: text, value })).max(MOST_DETAILS),
  /** A `WayIn`. Any word is good here, as with the name: an older app has to read what a newer one wrote. */
  via: z.string().min(1).max(40),
  /** The conversation in the app, or the wake of the shepherd, that it came from. Null for the other ways. */
  conversation: z.string().max(100).nullable(),
  /** Which agent it was, for a way in that knows more than one. Left out, `via` is its name. */
  agent: z.string().min(1).max(200).optional(),
  askedTs: moment,
  state: z.enum([
    "waiting",
    "running",
    "done",
    "failed",
    "declined",
    "replaced",
  ]),
  /** How the owner answered, in an entry from when that was needed. Null in every newer one. */
  answeredBy: z.enum(["button", "words"]).nullable(),
  answeredTs: moment.nullable(),
  /** Who took it on: made up anew for each attempt, so two at once cannot both have it. */
  claim: z.string().max(100).nullable(),
  /** What came of it, for the owner. */
  outcome: text.nullable(),
})
export type Approval = z.infer<typeof approval>
export type Approvals = readonly Approval[]

/** The stored list or a page of the record, or null when it is damaged. */
export function parseApprovals(saved: unknown): Approvals | null {
  const read = z.array(approval).safeParse(saved)
  return read.success ? read.data : null
}

/** Its state for a person: one that nobody took on in time is over. */
export const stateAt = (
  { state, askedTs }: Pick<Approval, "state" | "askedTs">,
  now: number
): Approval["state"] | "expired" =>
  state === "waiting" && now - askedTs >= ANSWER_WITHIN_MS ? "expired" : state

export type Asked = Pick<
  Approval,
  | "id"
  | "capability"
  | "input"
  | "summary"
  | "details"
  | "conversation"
  | "agent"
  | "askedTs"
> & { via: WayIn }

/** Adds a change. Two at once are two acts, also about the same thing: one can be the stop of a bot. */
export function ask(approvals: Approvals, asked: Asked): Approvals {
  // The same change can be made twice when an answer of the store got lost.
  if (approvals.some(({ id }) => id === asked.id)) return approvals
  return [
    ...approvals,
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

/**
 * The oldest entries that are over, to move into the record. Empty while the list holds
 * fewer than twice `FILED_AT_ONCE` of them.
 */
export function toFile(approvals: Approvals, now: number): Approvals {
  const over = approvals.filter(
    ({ state, askedTs }) =>
      (state !== "waiting" && state !== "running") ||
      now - askedTs >= OVER_AFTER_MS
  )
  return over.length < 2 * FILED_AT_ONCE ? [] : over.slice(0, FILED_AT_ONCE)
}

const change = (
  approvals: Approvals,
  id: string,
  next: Partial<Approval>
): Approvals =>
  approvals.map((one) => (one.id === id ? { ...one, ...next } : one))

/** Takes a change on, for whoever made up `claim`. Null when it does not wait any more. */
export function take(
  approvals: Approvals,
  id: string,
  { claim, now }: { claim: string; now: number }
): Approvals | null {
  const one = approvals.find((each) => each.id === id)
  if (!one) return null
  if (one.claim === claim) return approvals
  if (stateAt(one, now) !== "waiting") return null
  return change(approvals, id, {
    state: "running",
    claim,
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

/** What a client is shown of a change. The input and the claim stay on the server. */
export interface ApprovalCard {
  id: string
  title: string
  summary: string
  details: { label: string; value: string }[]
  via: Approval["via"]
  askedTs: number
  state: Approval["state"] | "expired"
  outcome: string | null
}

export const cardOf = (one: Approval, now: number): ApprovalCard => ({
  id: one.id,
  title: isCapabilityName(one.capability)
    ? CAPABILITIES[one.capability].title
    : one.capability,
  summary: one.summary,
  details: one.details,
  via: one.via,
  askedTs: one.askedTs,
  state: stateAt(one, now),
  outcome: one.outcome,
})
