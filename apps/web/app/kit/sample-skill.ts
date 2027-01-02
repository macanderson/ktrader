/** Made-up days for the Lab's table of where the odds are better. */
import { skillBoard, skillDay, skillDayOf } from "@ktrader/core/learning/skill"
import type { SkillRead } from "@ktrader/live/odds-skill"

const DAY = 86_400_000
const MINUTE = 60_000
const FIRST = Date.UTC(2026, 9, 1, 12)
const DAYS = 21
const EVENTS = 96

/** Numbers from 0 to 1 that are spread evenly and look mixed, the same on every load. Each has a step of its own. */
const mixed = (step: number) => {
  let at = 0
  return (): number => (at = (at + step) % 1)
}

export function sampleSkill(): SkillRead {
  const [truths, forOurs, forKalshi, lefts, moves, ends] = [
    ...[mixed(Math.SQRT2 - 1), mixed(Math.sqrt(3) - 1)],
    ...[mixed(Math.sqrt(5) - 2), mixed(Math.sqrt(7) - 2)],
    ...[mixed(Math.sqrt(11) - 3), mixed(Math.sqrt(13) - 3)],
  ] as const
  const days = Array.from({ length: DAYS }, (_, n) => {
    const closeTs = FIRST + n * DAY
    const rows = Array.from({ length: EVENTS }, (_, event) => {
      const truth = 0.02 + 0.96 * truths()
      const near = (width: number, next: () => number): number =>
        Math.min(0.995, Math.max(0.005, truth + width * (next() - 0.5)))
      const left = 1 + Math.floor(20 * lefts())
      return {
        ...{ event: `${n}-${event}`, coin: event % 3 ? "BTC" : "ETH", closeTs },
        ...{
          ts: closeTs - left * MINUTE,
          ours: near(0.1, forOurs),
          kalshi: near(0.2, forKalshi),
        },
        liveliness: 0.4 + 1.6 * moves(),
        won: ends() < truth ? (1 as const) : (0 as const),
      }
    })
    return { day: skillDayOf(closeTs), sums: skillDay(rows) }
  })
  return {
    ...{ lines: skillBoard(days), version: "sample", unsettled: 0 },
    sealedAfter: null,
    days: { from: "2026-10-01", to: "2026-10-21", count: DAYS },
  }
}
