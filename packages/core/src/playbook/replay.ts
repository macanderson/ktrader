/** What a playbook would have made of the past. */
import type { BacktestTrade } from "../backtest"
import type { Standing } from "../playbook"
import { newYorkDay } from "../time"
import type { Belief } from "./belief"
import type { PlaybookSettings } from "./choose"
import { catchUp, follow, newMemory } from "./memory"
import type { PastWindow } from "../strategy/window"

export interface PlaybookReplay {
  /** What the picked rules did, every trade at the rule's full size. */
  trades: BacktestTrade[]
  /** Who was picked for each window, and for which part of the full size. */
  picks: { ts: number; ruleId: string | null; share: number }[]
  /** How the rules stood before the first window of each New York day. */
  days: { ts: number; standings: Standing[] }[]
  /** What is known about each rule in the end. */
  beliefs: ReadonlyMap<string, Belief>
}

/** `windows` are sorted by when they opened, and none overlaps the next. */
export function replayPlaybook(
  rules: readonly string[],
  windows: readonly PastWindow[],
  set: PlaybookSettings
): PlaybookReplay {
  const trades: BacktestTrade[] = []
  const picks: PlaybookReplay["picks"] = []
  const days: PlaybookReplay["days"] = []
  let memory = newMemory(rules, set)
  let day = ""

  for (const window of windows) {
    const { openTs } = window
    const step = follow(memory, window, set)
    memory = step.memory
    const { ruleId, share, standings } = step.choice
    picks.push({ ts: openTs, ruleId, share })
    if (ruleId !== null) trades.push(...(window.trades.get(ruleId) ?? []))
    if (newYorkDay(openTs) !== day) {
      day = newYorkDay(openTs)
      days.push({ ts: openTs, standings })
    }
  }
  const { beliefs } = catchUp(memory, set, Infinity)
  return { trades, picks, days, beliefs }
}
