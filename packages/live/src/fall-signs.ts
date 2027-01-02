/**
 * The sign of the watch that goes by how far the gap to the price fell
 * (`@ktrader/core/watch/fall-sign`): which series have one, how each is set, and the
 * document that keeps it. It reads the days that the gap sign of the same series has taken,
 * so it reads no market of its own, and begins where that one does.
 *
 * **It is on trial.** It is shown, and sends no message and wakes nobody, for as long as the gap
 * sign stands in its test. On the day on which that one fails, this one takes its
 * place and its half of the owner's number, unless it has failed the same test by then
 * (`watchNews`, `sign-tests.ts`).
 *
 * Every number here was fixed by a rule that was written down before it was counted, and
 * before the sign's first day: macanderson/ktrader-data, `notes/shepherd/PLAN.md`, section
 * 20. None may follow what the sign has seen since. Another idea is another sign.
 */
import { fallStep } from "@ktrader/core/watch/fall-sign"
import type {
  FallDay,
  FallOutcome,
  FallSignRule,
} from "@ktrader/core/watch/fall-sign"
import { gapDayReading } from "@ktrader/core/watch/gap-day"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import {
  isBoolean,
  isCount,
  isInteger,
  isOdds,
  listOf,
  oneOf,
  recordOf,
  shape,
} from "@ktrader/db/check"

import { ALARMS_KEPT, LINES_KEPT, readGapSigns } from "./gap-signs"
import type { GapSignPlan, SavedGapSign } from "./gap-signs"

const DAY = 86_400_000
/** The first UTC day that may score. */
export const FALL_FIRST_DAY = Date.UTC(2027, 0, 3)

const OLD_DAYS = 56
const NEW_DAYS = 3
const LEAST_SAME = 10

/** Once in at most so many years a sign may ring by mistake: the columns of `LINES`, one for each choice of the owner. */
const YEARS = [8 / 12, 2, 4, 8, 16] as const
/**
 * By `Coin.id`: the line at each of `YEARS`, as `FallSignRule.line`. The lowest with
 * which every form of made-up day that fits the series keeps the promise. The series move by
 * themselves in different ways, so the lines differ. A coin that is not here has no such sign.
 * They rest on how far the days of the research tables spread. Where the app's days spread
 * further the sign rings too often, and its test is there to show that.
 */
const LINES: Readonly<Record<string, readonly number[]>> = {
  BTC: [0.4, 0.5, 0.56, 0.6, 0.66],
  ETH: [0.3, 0.36, 0.38, 0.42, 0.44],
  SOL: [0.34, 0.4, 0.44, 0.48, 0.5],
  XRP: [0.4, 0.48, 0.52, 0.58, 0.62],
}

export interface FallSignPlan {
  /** The gap sign of the same series: its days are read. */
  gap: GapSignPlan
  rule: FallSignRule
}

/**
 * The fall signs beside these gap signs.
 *
 * @param years Once in so many years each of them may ring by mistake. Between two columns
 *   the line of the higher one holds, and above the last nobody has counted: none then.
 */
export const fallSignsOf = (
  gaps: readonly GapSignPlan[],
  years: number
): FallSignPlan[] =>
  gaps.flatMap((gap) => {
    const lines = Object.hasOwn(LINES, gap.coin) ? LINES[gap.coin] : undefined
    const column = YEARS.findIndex((most) => years <= most)
    const line = lines?.[column]
    if (line === undefined) return []
    const begins = gap.rule.firstPlace
    return [
      {
        gap,
        rule: {
          oldDays: OLD_DAYS,
          newDays: NEW_DAYS,
          leastSame: LEAST_SAME,
          firstPlace:
            begins === null ? null : Math.max(begins, FALL_FIRST_DAY / DAY),
          line,
        },
      },
    ]
  })

export interface FallSignLine {
  /** The UTC day, in days since 1970. */
  place: number
  outcome: Exclude<FallOutcome, "before_first">
  /** How far the fall was on its way to the alarm, from 0 to 1. */
  share: number
  alarm: boolean
}

export interface SavedFallSign {
  /** The last day that it took, scored or not. */
  lastPlace: number
  counted: number
  refused: number
  /** The newest days, oldest first. */
  lines: FallSignLine[]
  /** The UTC days on which it rang, in days since 1970, oldest first. */
  alarms: number[]
}

export interface FallSignsRecord {
  /** By `GapSignPlan.dataset`. */
  signs: Record<string, SavedFallSign>
}

const isRecord = shape<FallSignsRecord>({
  signs: recordOf(
    shape<SavedFallSign>({
      lastPlace: isInteger,
      counted: isCount,
      refused: isCount,
      lines: listOf(
        shape<FallSignLine>({
          place: isInteger,
          outcome: oneOf<FallSignLine["outcome"]>({
            blind: true,
            refused: true,
            counted: true,
          }),
          share: isOdds,
          alarm: isBoolean,
        })
      ),
      alarms: listOf(isInteger),
    })
  ),
})

/** "watch/fall-signs.json" */
export const fallSignsDocument: JsonDocument<FallSignsRecord> = jsonDocument(
  "watch/fall-signs.json",
  (saved) => (isRecord(saved) ? saved : null)
)
export const readFallSigns = async (
  store: DocumentStore
): Promise<FallSignsRecord | null> =>
  (await fallSignsDocument.load(store)).value

/** The days that the gap sign has taken and that could be read, with the kinds of day that it goes by. */
function readDays({ rule }: GapSignPlan, saved: SavedGapSign): FallDay[] {
  const { cuts } = saved.state
  if (!cuts) return []
  return saved.lines.flatMap((line) => {
    const read = gapDayReading(line, { leastGaps: rule.leastGaps, cuts })
    return read
      ? [{ place: line.place, spread: read.value, kind: read.kind }]
      : []
  })
}

/** The sign after every day that the gap sign has taken and it has not. The same one when there is none. */
export function takeFallDays(
  { gap, rule }: FallSignPlan,
  before: SavedFallSign | null,
  saved: SavedGapSign
): SavedFallSign | null {
  const { firstPlace } = rule
  // Until the kinds of day are fixed, no day can be judged.
  if (firstPlace === null || !saved.state.cuts) return before
  const days = readDays(gap, saved)
  return saved.lines.reduce<SavedFallSign | null>((sign, { place }) => {
    if (place < firstPlace || (sign && place <= sign.lastPlace)) return sign
    const { alarms, lines, counted, refused } = sign ?? {
      alarms: [],
      lines: [],
      counted: 0,
      refused: 0,
    }
    const { outcome, share, alarm } = fallStep(
      { ...rule, firstPlace },
      days,
      place,
      alarms.at(-1) ?? null
    )
    if (outcome === "before_first") return sign
    return {
      lastPlace: place,
      counted: counted + (outcome === "counted" ? 1 : 0),
      refused: refused + (outcome === "refused" ? 1 : 0),
      lines: [...lines, { place, outcome, share, alarm }].slice(-LINES_KEPT),
      alarms: alarm ? [...alarms, place].slice(-ALARMS_KEPT) : alarms,
    }
  }, before)
}

/**
 * Gives each sign the days that the gap signs have taken since. The same days give the same
 * document, so two runs at once do no harm.
 */
export async function feedFallSigns(
  store: DocumentStore,
  plans: readonly FallSignPlan[]
): Promise<void> {
  const gaps = await readGapSigns(store)
  if (!gaps) return
  await updateDocument(store, fallSignsDocument, (saved) => {
    const signs = { ...saved?.signs }
    let isNew = false
    for (const plan of plans) {
      const { dataset } = plan.gap
      const gap = gaps.signs[dataset]
      const before = signs[dataset] ?? null
      const next = gap ? takeFallDays(plan, before, gap) : before
      if (next === null || next === before) continue
      signs[dataset] = next
      isNew = true
    }
    return isNew ? { signs } : null
  })
}
