/**
 * What the search keeps, each part with one writer:
 *
 * - `search/settings.json`: whether it runs, how much, and its plan. A person or an agent
 *   changes it (`search_set`). The plan lies here and not in this repository, because
 *   its numbers are ktrader's own.
 * - `search/state.json`: where the loop is. Only the loop writes it (`loop.ts`).
 * - `search/scored/<part>.json`: every rule ever scored on a dataset, by its hash, in parts that
 *   are written once. So no rule is scored or counted twice on one, in no round and by no plan.
 * - `search/tracks/<round>.json`: what the rules did that passed the first bar and got a
 *   place, day by day and window by window.
 */
import type { Coverage } from "@ktrader/core/search/coverage"
import type { Cuts, SearchPlan } from "@ktrader/core/search/plan"
import type { CheckResult, RoundState } from "@ktrader/core/search/round"
import type { SearchRule } from "@ktrader/core/search/rule"
import type { Ranged } from "@ktrader/core/search/together"
import { jsonDocument } from "@ktrader/db"
import type { JsonDocument } from "@ktrader/db"
import {
  isCount,
  isMoment,
  isNumber,
  isText,
  listOf,
  orNull,
  shape,
} from "@ktrader/db/check"

/** What has to be shown before the loop may run, for the plan that it runs. */
export interface SearchProof {
  /** The `TIERS_VERSION` and the plan that the made-up rounds were run with. */
  tiers: number
  plan: string
  /** Rules compared with the backtest on the search days, and those that were not the same trade by trade. */
  parityRules: number
  parityOff: number
  /** Rounds on days without an edge and without costs, and those that sent a rule on to paper. */
  emptyRounds: number
  emptyPassed: number
  /** Rounds with a planted edge, and those that found it. */
  plantedRounds: number
  plantedFound: number
}

export interface SearchSettings {
  isOn: boolean
  /** Minutes of computing in a day, at most. */
  minutesADay: number
  /** A round begins so many hours after the one before, at the earliest. */
  hoursBetween: number
  plan: SearchPlan | null
  proof: SearchProof | null
  /** When these were last changed, by whom, and why. */
  ts: number
  by: string
  why: string
}

export const FIRST_SETTINGS: SearchSettings = {
  ...{ isOn: false, minutesADay: 20, hoursBetween: 24 },
  ...{ plan: null, proof: null, ts: 0, by: "nobody", why: "It was never on." },
}

/** The plan and the proof are told apart by `planProblem` and `loopProblem`, which say what is wrong. */
const isThing = (value: unknown): value is never =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isSettings = shape<SearchSettings>({
  isOn: (value): value is boolean => typeof value === "boolean",
  minutesADay: isNumber,
  hoursBetween: isNumber,
  plan: orNull(isThing),
  proof: orNull(isThing),
  ts: isMoment,
  by: isText,
  why: isText,
})

export const settingsDocument: JsonDocument<SearchSettings> = jsonDocument(
  "search/settings.json",
  (saved) => (isSettings(saved) ? saved : null)
)

/** A round that is over, in the numbers that stay. */
export interface RoundNote {
  number: number
  lane: string
  /** "my-plan@1" */
  plan: string
  startedTs: number
  endedTs: number
  scored: number
  copies: number
  /** Standard errors above zero that the first tier asked for. */
  bar: number
  /** How many independent tries the round was worth. */
  effective: number
  passed: number
  /** Groups of near-copies that were sent on, and those that wait for recorded books. */
  replayed: number
  needBooks: number
  /** Those that passed the replay and got a place in the check, and those that passed it. */
  checked: number
  survived: number
  /** The experiment that the round is registered as. */
  experiment: string
}

/** A rule that passed every tier. */
export interface Survivor {
  hash: string
  rule: SearchRule
  /** The dataset that it was found on. */
  dataset: string
  /** What it does, in words. */
  words: string
  round: number
  ts: number
  check: CheckResult
  /** Its place among the candidates. Null until it is written down there. */
  candidate: number | null
  candidateTs: number | null
  /** Why it is no candidate yet. Null once it is one. */
  waitsFor: string | null
}

export interface LaneState {
  /** Rules of the lane that were tried, and all there are. Null while nobody has counted them. */
  next: number
  size: number | null
  /** When its last round began. */
  lastTs: number
}

export interface SearchState {
  /** The plan that the lanes are about: "my-plan@1". */
  plan: string | null
  cuts: Cuts
  lanes: Record<string, LaneState>
  round: RoundState | null
  roundTs: number
  /** Parts of `search/scored` that are written. */
  parts: number
  totals: {
    scored: number
    copies: number
    effective: number
    passed: number
    replayed: number
    checked: number
    survived: number
  }
  coverage: Coverage
  /** The newest last, and no more than `ROUNDS_KEPT`. */
  rounds: RoundNote[]
  survivors: Survivor[]
  /** Every rule that was ever checked, and on the days of which dataset. An idea is checked once on each. */
  checked: { dataset: string; rule: SearchRule }[]
  /** How many independent edges the survivors are. */
  edges: Ranged
  /** Computing on the UTC day `day`, in milliseconds. */
  spent: { day: number; ms: number }
  /** What it waits for, in one sentence. Null while it works. */
  waitsFor: string | null
  /** When the next round may begin. Null when nobody can say. */
  nextTs: number | null
  ts: number
}

export const ROUNDS_KEPT = 200

export const FIRST_STATE: SearchState = {
  ...{ plan: null, cuts: {}, lanes: {}, round: null, roundTs: 0, parts: 0 },
  totals: {
    ...{ scored: 0, copies: 0, effective: 0, passed: 0 },
    ...{ replayed: 0, checked: 0, survived: 0 },
  },
  ...{ coverage: {}, rounds: [], survivors: [], checked: [], edges: null },
  spent: { day: 0, ms: 0 },
  ...{ waitsFor: null, nextTs: null, ts: 0 },
}

/** The loop is the only writer, so the outer form is all that is asked for. */
const isState = shape<SearchState>({
  plan: orNull(isText),
  cuts: isThing,
  lanes: isThing,
  round: orNull(isThing),
  roundTs: isMoment,
  parts: isCount,
  totals: isThing,
  coverage: isThing,
  rounds: listOf(isThing),
  survivors: listOf(isThing),
  checked: listOf(isThing),
  edges: orNull(isThing),
  spent: isThing,
  waitsFor: orNull(isText),
  nextTs: orNull(isMoment),
  ts: isMoment,
})

export const stateDocument: JsonDocument<SearchState> = jsonDocument(
  "search/state.json",
  (saved) => (isState(saved) ? saved : null)
)

/** Letters of `searchHash`. */
export const HASH_LENGTH = 14

export interface ScoredPart {
  /** What they were scored on. The same rule on another series is another try. */
  dataset: string
  /** The hashes, each `HASH_LENGTH` letters, one after the other. */
  hashes: string
  /** One number for the trades of each: `Ledger.prints`. */
  prints: number[]
}

export const scoredDocument = (part: number): JsonDocument<ScoredPart> =>
  jsonDocument(`search/scored/${part.toString()}.json`, (saved) =>
    isScored(saved) ? saved : null
  )
const isScored = shape<ScoredPart>({
  dataset: isText,
  hashes: isText,
  prints: listOf(isNumber),
})

/** What one rule did on the search days. */
export interface StoredTrack {
  hash: string
  /** By day: the New York day, the profit in hundredths of a cent for one contract a trade, the contracts, and the growth in percent at the stake `FIXED_STAKE`. */
  days: [day: string, pnl: number, contracts: number, growth: number][]
  /** By market: its open in minutes since 1970, the side, and the profit in hundredths of a cent. */
  windows: [minute: number, side: "yes" | "no", pnl: number][]
}

export const tracksDocument = (
  round: number
): JsonDocument<{ tracks: StoredTrack[] }> =>
  jsonDocument(`search/tracks/${round.toString()}.json`, (saved) =>
    isTracks(saved) ? saved : null
  )
const isTracks = shape<{ tracks: StoredTrack[] }>({ tracks: listOf(isThing) })
