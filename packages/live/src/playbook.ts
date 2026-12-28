/**
 * Follows the rules of a playbook on paper, window by window, so that the next one
 * can go to the rule that has earned it.
 *
 * All it knows follows from the past. If its document is lost or damaged, or the
 * rules change, it reads the last months again and ends up where it was.
 */
import { createHash } from "node:crypto"

import type { Choice, PlaybookRule } from "@ktrader/core"
import { trustOn } from "@ktrader/core/learning/trust"
import type { Belief, RuleResult } from "@ktrader/core/playbook/belief"
import type { PlaybookSettings } from "@ktrader/core/playbook/choose"
import {
  follow,
  type Memory,
  netOf,
  newMemory,
  pickFor,
} from "@ktrader/core/playbook/memory"
import { playWindow } from "@ktrader/core/playbook/window"
import {
  type DocumentStore,
  type JsonDocument,
  jsonDocument,
  type Viewer,
} from "@ktrader/db"
import {
  type Check,
  isAmount,
  isCount,
  isId,
  isMoment,
  isNumber,
  isText,
  listOf,
  orNull,
  shape,
} from "@ktrader/db/check"

import { type BarsLoader, nextBars, startFor } from "./bars"
import { readTrust } from "./trust"

const SERIES = "KXBTC15M"
const WINDOW = 900_000
/** Raise this when the same bars would lead to other results than before. */
const VERSION = 1
/** Picks kept for the page: at least a week of them. */
const PICKS = 700

export interface Playbook {
  rules: readonly PlaybookRule[]
  settings: PlaybookSettings
}

/** One window that a rule was picked for. */
export interface Pick {
  openTs: number
  ruleId: string
  /** The part of its full size it was allowed to trade. */
  share: number
  /** What it made per contract after fees, in price units. Null when it did not trade. */
  net: number | null
}

export interface PlaybookState {
  /** Every window that closed by then has been counted. */
  through: number
  memory: Memory
  /** Oldest first. */
  picks: Pick[]
}

interface Saved {
  /** Names the rules and settings it was learned with. */
  key: string
  through: number
  beliefs: { ruleId: string; belief: Belief }[]
  news: { ruleId: string; result: RuleResult }[]
  usual: number | null
  picks: Pick[]
}

const isResult: Check<RuleResult> = shape<RuleResult>({
  ts: isMoment,
  inputs: listOf(isNumber),
  net: isNumber,
})
const isSaved = shape<Saved>({
  key: isId,
  through: isMoment,
  beliefs: listOf(
    shape<Saved["beliefs"][number]>({
      ruleId: isId,
      belief: shape<Belief>({
        ts: isMoment,
        results: isCount,
        mean: listOf(isNumber),
        cov: listOf(isNumber),
        noise: isAmount,
      }),
    })
  ),
  news: listOf(
    shape<Saved["news"][number]>({ ruleId: isText, result: isResult })
  ),
  usual: orNull(isAmount),
  picks: listOf(
    shape<Pick>({
      openTs: isMoment,
      ruleId: isText,
      share: isAmount,
      net: orNull(isNumber),
    })
  ),
})

const documentOf = ({ userId }: Viewer): JsonDocument<Saved> =>
  jsonDocument(`playbook/${userId}.json`, (saved) =>
    isSaved(saved) ? saved : null
  )

const keyOf = ({ rules, settings }: Playbook): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        VERSION,
        settings,
        rules.map((one) => [one.id, one.rule]),
      ])
    )
    .digest("hex")
    .slice(0, 32)

/** What is known by now. Null when that is nothing, or was learned with other rules. */
export async function readPlaybook(
  store: DocumentStore,
  viewer: Viewer,
  playbook: Playbook
): Promise<PlaybookState | null> {
  const { value } = await documentOf(viewer).load(store)
  return value && stateOf(value, playbook)
}

function stateOf(
  { key, through, beliefs, news, usual, picks }: Saved,
  playbook: Playbook
): PlaybookState | null {
  if (key !== keyOf(playbook)) return null
  const byRule = new Map(beliefs.map((one) => [one.ruleId, one.belief]))
  return { through, memory: { beliefs: byRule, news, usual }, picks }
}

/**
 * Adds the windows that have finished since the last time, a day of them at most.
 * True while there is more to do: call it again. Of two calls at once, one has
 * worked in vain and leaves the rest to the other.
 *
 * It never gets ahead of `advanceTrust`, because a rule may go by the trust that
 * our own odds had at the time.
 */
export async function advancePlaybook(
  store: DocumentStore,
  viewer: Viewer,
  playbook: Playbook,
  load: BarsLoader,
  now: number,
  signal?: AbortSignal
): Promise<boolean> {
  const { rules, settings } = playbook
  const document = documentOf(viewer)
  const [{ value, etag }, trust] = await Promise.all([
    document.load(store),
    readTrust(store, SERIES),
  ])
  if (!trust) return false
  const { through, memory, picks } = (value && stateOf(value, playbook)) ?? {
    through: startFor(SERIES, now),
    memory: newMemory(
      rules.map(({ id }) => id),
      settings
    ),
    picks: [],
  }
  const until = Math.min(now, trust.through)
  const next = await nextBars(load, SERIES, through, until, signal)
  if (!next) return false

  let known = memory
  for (const one of next.bars) {
    const window = playWindow(one, rules, trustOn(trust.nights, one.openTs))
    const step = follow(known, window, settings)
    known = step.memory
    const { ruleId, share } = step.choice
    if (ruleId === null) continue
    const made = window.trades.get(ruleId) ?? []
    const net = made.length > 0 ? netOf(made) : null
    picks.push({ openTs: window.openTs, ruleId, share, net })
  }
  const saved = await document.replace(
    store,
    {
      key: keyOf(playbook),
      through: next.through,
      beliefs: Array.from(known.beliefs, ([ruleId, belief]) => ({
        ruleId,
        belief,
      })),
      news: [...known.news],
      usual: known.usual,
      picks: picks.slice(-PICKS),
    },
    etag
  )
  return saved !== null && next.isBehind
}

/**
 * Who may trade the window that opens at `openTs`, when Bitcoin is expected to move
 * by `expectedMove` in it. Null when a result that is out by then has not been
 * counted yet.
 */
export function choiceFor(
  { through, memory }: PlaybookState,
  { settings }: Playbook,
  openTs: number,
  expectedMove: number | null
): Choice | null {
  return through < openTs - WINDOW
    ? null
    : pickFor(memory, settings, openTs, expectedMove)
}
