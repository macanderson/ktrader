/**
 * What a playbook knows, and how that grows by one finished window at a time. The
 * backtest feeds it months at once, the live playbook a window every 15 minutes,
 * and both arrive at the same picks.
 */
import type { BacktestTrade } from "../backtest"
import type { Choice } from "../playbook"
import { learn, newBelief } from "./belief"
import type { Belief, RuleResult } from "./belief"
import { choose } from "./choose"
import type { PlaybookSettings } from "./choose"

/** Kalshi needs a few seconds after the close to publish a result. So the window before the next one is never known in time. */
export const KNOWN_AFTER_MS = 10_000

/** Everything that opened and closed together. */
export interface PastWindow {
  openTs: number
  closeTs: number
  /** How far Bitcoin was expected to move in it, as seen at the open: one standard deviation, as a share of the price. */
  expectedMove: number | null
  /** What each rule did, by its id. Rules that did not trade are left out. */
  trades: ReadonlyMap<string, readonly BacktestTrade[]>
}

export interface Memory {
  /** What is known about each rule, by its id. */
  beliefs: ReadonlyMap<string, Belief>
  /** Results that came too late for the last pick. */
  news: readonly { ruleId: string; result: RuleResult }[]
  /** The usual `expectedMove` of late. Above it the market counts as wild, below it as calm. */
  usual: number | null
}

/** Windows until half of what counts as usual is new: a week. */
const USUAL_HALF_LIFE = 672
const FADE = 1 - 0.5 ** (1 / USUAL_HALF_LIFE)

export const newMemory = (
  rules: readonly string[],
  set: PlaybookSettings
): Memory => ({
  beliefs: new Map(rules.map((id) => [id, newBelief(set)])),
  news: [],
  usual: null,
})

/** Null when it cannot be said. */
export const isWild = (
  { usual }: Pick<Memory, "usual">,
  expectedMove: number | null
): boolean | null =>
  expectedMove === null || usual === null ? null : expectedMove > usual

/**
 * The conditions of a moment as `RuleResult.inputs`: what a rule always makes, and
 * the difference between a wild and a calm market, half of it up and half of it down.
 */
function inputsOf(memory: Memory, expectedMove: number | null): number[] {
  const wild = isWild(memory, expectedMove)
  return [1, wild === null ? 0 : wild ? 0.5 : -0.5]
}

/** Learns from every result that is known by `ts`. */
export function catchUp(
  memory: Memory,
  set: PlaybookSettings,
  ts: number
): Memory {
  const beliefs = new Map(memory.beliefs)
  for (const { ruleId, result } of memory.news) {
    const belief = beliefs.get(ruleId)
    if (belief && result.ts <= ts)
      beliefs.set(ruleId, learn(belief, set, result))
  }
  return {
    ...memory,
    beliefs,
    news: memory.news.filter(({ result }) => result.ts > ts),
  }
}

/** Who may trade the window that opens at `openTs`, when Bitcoin is expected to move by `expectedMove` in it. */
export function pickFor(
  memory: Memory,
  set: PlaybookSettings,
  openTs: number,
  expectedMove: number | null
): Choice {
  const { beliefs } = catchUp(memory, set, openTs)
  return choose(beliefs, set, openTs, inputsOf(memory, expectedMove))
}

/** What one rule made in one window per contract, after fees, however often it went in and out. */
export function netOf(trades: readonly BacktestTrade[]): number {
  const qty = trades.reduce((sum, trade) => sum + trade.qty, 0)
  const pnl = trades.reduce((sum, trade) => sum + trade.pnl, 0)
  return pnl / qty
}

/** Adds the next finished window, and says who was picked for it before it opened. */
export function follow(
  memory: Memory,
  { openTs, closeTs, expectedMove, trades }: PastWindow,
  set: PlaybookSettings
): { memory: Memory; choice: Choice } {
  const before = catchUp(memory, set, openTs)
  const inputs = inputsOf(memory, expectedMove)
  const ts = closeTs + KNOWN_AFTER_MS
  const news = Array.from(trades).flatMap(([ruleId, made]) =>
    made.length > 0
      ? [{ ruleId, result: { ts, inputs, net: netOf(made) } }]
      : []
  )
  const usual = memory.usual ?? expectedMove
  return {
    choice: choose(before.beliefs, set, openTs, inputs),
    memory: {
      beliefs: before.beliefs,
      news: [...before.news, ...news],
      usual:
        usual === null || expectedMove === null
          ? usual
          : usual * (expectedMove / usual) ** FADE,
    },
  }
}
