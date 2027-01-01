/**
 * Made-up days for a day sign (`watch/day-sign.ts`). They stand for no market: no number of a
 * study is in them, so a test on them says how a rule behaves, never how often it will ring.
 */
import type { SignDay } from "../watch/day-sign"
import { createRandom } from "./random"

const KINDS = ["quiet", "middle", "wild"]

/**
 * A level for each kind, chance around it, and now and then a day without a reading.
 * Days of one kind can change places while `shape` is 1.
 *
 * @param shape What each day's value is multiplied by. Its argument counts the days from 0.
 * @param stay The chance that a day simply keeps the kind of the day before, so that kinds come in runs. 0: every day draws its kind anew.
 */
export function madeUpSignDays(
  seed: number,
  days: number,
  shape: (at: number) => number = () => 1,
  stay = 0
): SignDay[] {
  const random = createRandom(seed)
  let last = 0
  return Array.from({ length: days }, (_, at) => {
    const kind =
      stay > 0 && at > 0 && random.uniform() < stay
        ? last
        : Math.floor(random.uniform() * 3)
    last = kind
    const value =
      (0.4 + 0.15 * kind) * Math.exp(0.15 * random.normal()) * shape(at)
    return {
      place: at + 1,
      reading:
        random.uniform() < 0.03 ? null : { value, kind: KINDS[kind] ?? "" },
    }
  })
}
