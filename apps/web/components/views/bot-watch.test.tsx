import { gapSignStandings } from "@ktrader/live/gap-sign-standing"
import type { WatchStanding } from "@ktrader/live/gap-sign-standing"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { WatchDetails, WatchView } from "@/components/bot/watch"

const words = (view: React.ReactElement): string =>
  renderToStaticMarkup(view)
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")

const STANDING: WatchStanding = {
  falseAlarmsAYear: 1,
  dividedAmong: { gapSigns: 4, resultSigns: 0 },
  signs: gapSignStandings(null, 0).map((sign) =>
    sign.series === "eth-15m"
      ? {
          ...sign,
          stage: "watching" as const,
          pastFilled: null,
          inDoubt: true,
          wayToAlarm: 0.999,
          daysCounted: 40,
          daysRefused: 2,
        }
      : sign
  ),
  resultSigns: [],
  problems: [],
}

it("shows how each sign stands, never nearer to an alarm than it is", () => {
  const text = words(<WatchView standing={STANDING} problem={null} />)
  expect(text).toContain(
    "Results and odds of all bots stay within about 1 false alarm a year. Gap signs can add more"
  )
  // The number is no promise of the gap signs.
  expect(text).not.toContain("over all signs")
  expect(text).toMatch(
    /Ethereum's 15-minute windows In doubt 99% 40 days 2 not usable/
  )
  expect(text).toMatch(/Bitcoin's 15-minute windows Not begun – 0 days/)
  expect(text).toMatch(/Solana's 15-minute windows Learning, 0 of 56 days/)
  expect(text).toContain("No signs of this bot yet")
})

it("says what is wrong, with the signs or in place of them", () => {
  const problem = "The saved signs of the watch could not be read."
  const beside = words(
    <WatchView standing={{ ...STANDING, problems: [problem] }} problem={null} />
  )
  expect(beside).toContain(problem)
  expect(beside).toContain("In doubt")
  const alone = words(
    <WatchView standing={null} problem="It did not answer." />
  )
  expect(alone).toContain("The signs could not be read")
  expect(alone).toContain("It did not answer.")
})

it("promises no time for a gap that halves, and says that a sign can miss it", () => {
  const text = words(<WatchDetails />)
  expect(text).toContain("shows within weeks or not at all.")
  expect(text).toContain("The fewer false alarms you choose, the more")
  expect(text).toContain("Bitcoin's sign needs the most evidence")
  // A number of days or weeks holds for one coin at one choice only.
  expect(text).not.toMatch(
    /\b(\d+|two|three|four|five|six|seven|eight) (day|week)s?\b/i
  )
})
