/** What a playbook starts with, and which rules it can take. */
import type { MarketBars } from "../backtest"
import type { MarketKind } from "../market"
import type { PlaybookRule } from "../playbook"
import type { Rule } from "../rule"
import { PRESETS } from "../rules/presets"
import { backtestProblem } from "../sim/backtest"
import type { PlaybookSettings } from "./choose"

/**
 * Replayed on three months of real windows, in which every ready-made rule lost
 * money, these settings let none of them trade.
 */
export const PLAYBOOK_SETTINGS: PlaybookSettings = {
  start: [-150, 0],
  spread: [125, 100],
  halfLife: 40,
  noise: 3_000,
  noiseWorth: 50,
  trust: 0.95,
}

/** What is known about a finished market: one price a minute, no order sizes, and our own odds as they were then. */
const example = (kind: MarketKind, minutes: number): MarketBars => ({
  ticker: "",
  kind,
  openTs: 0,
  closeTs: minutes * 60_000,
  floorStrike: 1,
  capStrike: null,
  result: "yes",
  stepMs: 60_000,
  bid: new Uint16Array(minutes),
  ask: new Uint16Array(minutes),
  low: new Uint16Array(minutes),
  high: new Uint16Array(minutes),
  odds: new Uint16Array(minutes).fill(1),
  bigNet: new Float32Array(minutes),
  index: new Float64Array(minutes).fill(1),
  history: new Float64Array(1),
  expectedMove: 0,
  lastWindowSd: 0,
})
const EXAMPLES = [example("updown", 15), example("above", 60)]

/** Why no playbook can judge a rule, in words for its owner. Null when one can. */
export const playbookProblem = (rule: Rule): string | null =>
  rule.market === "range"
    ? "The playbooks work with the 15-minute windows and the hourly price levels only."
    : backtestProblem(rule, EXAMPLES)

/**
 * Ready-made rules for the Backtest page only. A new rule in the playbook makes it
 * read the last months again and start its record over, so a rule joins on purpose.
 */
const BACKTEST_ONLY: ReadonlySet<string> = new Set(["early-dip", "early-drop"])

const rulesFor = (kind: MarketKind): readonly PlaybookRule[] =>
  PRESETS.filter(
    ({ id, rule }) =>
      rule.market === kind &&
      !BACKTEST_ONLY.has(id) &&
      playbookProblem(rule) === null
  ).map(({ id, name, rule }) => ({ id, name, rule }))

/** The ready-made rules for the 15-minute windows that a playbook can judge. */
export const PLAYBOOK_RULES = rulesFor("updown")

/** The same for the hourly price levels. */
export const HOURLY_PLAYBOOK_RULES = rulesFor("above")
