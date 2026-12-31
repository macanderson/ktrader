/**
 * A rule while it is being typed, and the days of a run. Pure helpers for the
 * form on the Backtest page: whether a draft is a rule is `parseRule`'s to say.
 */
import type { Entry, OrderStyle, Rule, Sizing } from "@ktrader/core"
import { parseRule } from "@ktrader/core/rules/schema"

import type { DatasetView, DayView } from "./api"

/** A rule in which any number may still be missing. */
export type Draft = Loose<Rule>
type Loose<T> = T extends number
  ? T | null
  : T extends object
    ? { [K in keyof T]: Loose<T[K]> }
    : T

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null

/** What a draft holds at a place such as "filters.price.min". */
export function valueAt(draft: Draft, path: string): unknown {
  let at: unknown = draft
  for (const key of path.split(".")) at = isFields(at) ? at[key] : undefined
  return at
}

/** A copy of the draft with one place changed. The draft itself stays as it is. */
export function withValue(draft: Draft, path: string, value: unknown): Draft {
  const change = (at: unknown, keys: string[]): unknown => {
    const [key, ...rest] = keys
    if (key === undefined) return value
    const fields = isFields(at) ? at : {}
    return { ...fields, [key]: change(fields[key], rest) }
  }
  return change(draft, path.split(".")) as Draft
}

/** Numbers that a rule may leave out. Everywhere else an empty field is a number that is missing. */
const MAY_BE_LEFT_OUT: ReadonlySet<string> = new Set(["entry.maxEdge"])

/** What a field for a number holds now. Null while it is empty, NaN while it is no number. */
export const withNumber = (
  draft: Draft,
  path: string,
  value: number | null
): Draft =>
  withValue(
    draft,
    path,
    value === null && MAY_BE_LEFT_OUT.has(path) ? undefined : value
  )

/** What each kind of signal starts with. Its numbers are for the owner to change. */
const ENTRIES: { [K in Entry["kind"]]: Extract<Entry, { kind: K }> } = {
  edge: { kind: "edge", minEdge: 2, odds: "blended" },
  price_move: { kind: "price_move", move: 8, seconds: 60, stance: "fade" },
  bitcoin_move: { kind: "bitcoin_move", bps: 5, seconds: 60, stance: "follow" },
  leader: { kind: "leader", pick: "leader" },
  last_window: { kind: "last_window", sd: 1.5, stance: "fade" },
  big_orders: {
    kind: "big_orders",
    dollars: 2_000,
    seconds: 60,
    stance: "follow",
  },
  always: { kind: "always", side: "yes" },
}
const ORDERS: { [K in OrderStyle["kind"]]: Extract<OrderStyle, { kind: K }> } =
  {
    take: { kind: "take", maxSlippage: 1 },
    wait: { kind: "wait", offset: 1, cancelAfter: 60, cancelOnMove: null },
  }
const SIZES: { [K in Sizing["kind"]]: Extract<Sizing, { kind: K }> } = {
  contracts: { kind: "contracts", contracts: 5 },
  dollars: { kind: "dollars", dollars: 5 },
  kelly: { kind: "kelly", fraction: 0.25, bankroll: 100, cap: 5 },
}

/** Another kind of signal, with what the old one had in common with it. */
export function withEntry(draft: Draft, kind: Entry["kind"]): Draft {
  if (draft.entry.kind === kind) return draft
  const start: Fields = { ...ENTRIES[kind] }
  for (const [key, value] of Object.entries(draft.entry))
    if (key !== "kind" && key in start && value !== null) start[key] = value
  return { ...draft, entry: start as Draft["entry"] }
}

export const withOrder = (draft: Draft, kind: OrderStyle["kind"]): Draft =>
  draft.order.kind === kind ? draft : { ...draft, order: ORDERS[kind] }

export const withSize = (draft: Draft, kind: Sizing["kind"]): Draft =>
  draft.size.kind === kind ? draft : { ...draft, size: SIZES[kind] }

export interface Checked {
  /** The rule, when the draft is one. */
  rule: Rule | null
  /** What is wrong, by place. One sentence each: the first that was found. */
  problems: ReadonlyMap<string, string>
}

export function checkDraft(draft: Draft): Checked {
  const parsed = parseRule(draft)
  if (parsed.ok) return { rule: parsed.rule, problems: new Map() }
  const problems = new Map<string, string>()
  for (const { field, message } of parsed.problems)
    if (!problems.has(field)) problems.set(field, message)
  return { rule: null, problems }
}

const DAY = 86_400_000

/** "2026-10-05" as the moment that day begins, in UTC. Null when it is no day. */
export function dayStart(day: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  const ts = Date.parse(`${day}T00:00:00Z`)
  // 31 February is read as a day in March. That is not the day that was meant.
  return Number.isNaN(ts) || dayOf(ts) !== day ? null : ts
}

/** The days of a dataset that are not locked, oldest first. */
export const openDays = (dataset: DatasetView): DayView[] =>
  dataset.days.filter(({ locked }) => !locked)

export const lockedDays = (dataset: DatasetView): DayView[] =>
  dataset.days.filter(({ locked }) => locked)

export interface Period {
  /** As the server takes them: a day counts when its last market closes after `from` and at or before `to`. */
  from: number
  to: number
  /** The open days in between. */
  days: DayView[]
}

/**
 * The run's days, from the first to the last day picked. Null when the two are
 * no days or the wrong way round. The server decides again: this is for the
 * words on the page.
 */
export function periodOf(
  dataset: DatasetView,
  firstDay: string,
  lastDay: string
): Period | null {
  const from = dayStart(firstDay)
  const last = dayStart(lastDay)
  if (from === null || last === null || last < from) return null
  const to = last + DAY
  return {
    from,
    to,
    days: openDays(dataset).filter((day) => day.to > from && day.to <= to),
  }
}

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")

/** "2026-10-05" as "Oct 5, 2026". A day of the data is a day in UTC, so no time zone moves it. */
export function dayWords(day: string): string {
  const [year = "", month = "", date = ""] = day.split("-")
  return `${MONTHS[Number(month) - 1] ?? month} ${Number(date)}, ${year}`
}

/** The day a moment falls on in UTC, as "2026-10-05". */
export const dayOf = (ts: number): string =>
  new Date(ts).toISOString().slice(0, 10)

/** "Oct 5 to Oct 11, 2026", or one day when both are the same. */
export function daysWords(firstDay: string, lastDay: string): string {
  if (firstDay === lastDay) return dayWords(firstDay)
  const first = dayWords(firstDay)
  const sameYear = firstDay.slice(0, 4) === lastDay.slice(0, 4)
  return `${sameYear ? first.replace(/, \d+$/, "") : first} to ${dayWords(lastDay)}`
}
