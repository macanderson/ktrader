/** What a playbook starts with, and which rules it can take. */
import type { MarketBars } from "../backtest"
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

const BARS = 15
/** What is known about a finished window: one price a minute, no order sizes, and our own odds as they were then. */
const EXAMPLE: MarketBars = {
  ticker: "",
  kind: "updown",
  openTs: 0,
  closeTs: BARS * 60_000,
  floorStrike: 1,
  capStrike: null,
  result: "yes",
  stepMs: 60_000,
  bid: new Uint16Array(BARS),
  ask: new Uint16Array(BARS),
  low: new Uint16Array(BARS),
  high: new Uint16Array(BARS),
  odds: new Uint16Array(BARS).fill(1),
  bigNet: new Float32Array(BARS),
  index: new Float64Array(BARS),
  history: new Float64Array(1),
  expectedMove: 0,
  lastWindowSd: 0,
}

/** Why the playbook cannot judge a rule, in words for its owner. Null when it can. */
export const playbookProblem = (rule: Rule): string | null =>
  rule.market === "updown"
    ? backtestProblem(rule, [EXAMPLE])
    : "The playbook works with the 15-minute windows only."

/** The ready-made rules it can judge. */
export const PLAYBOOK_RULES: readonly PlaybookRule[] = PRESETS.filter(
  ({ rule }) => playbookProblem(rule) === null
).map(({ id, name, rule }) => ({ id, name, rule }))
