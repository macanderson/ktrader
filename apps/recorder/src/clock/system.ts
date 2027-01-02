/**
 * The clock of the machine that this runs on. Only the two `main.ts` import it: the shifts on Vercel
 * share `watch.ts` and never ask chronyd (packages/platform-tests/src/recorder-reads-only.test.ts).
 */
import { askChrony } from "./chrony"
import { WallClock } from "./wall"
import type { ClockSource } from "./watch"

/** chronyd on this machine, and the clocks of its system. `wallMs` is `Date.now`. */
export function systemClockSource(wallMs: () => number): ClockSource {
  const wall = new WallClock({
    wallMs,
    monoUs: () => Number(process.hrtime.bigint()) / 1_000,
  })
  return {
    ask: () => askChrony(),
    look: () => wall.look(),
    after: (ts) => wall.after(ts),
  }
}
