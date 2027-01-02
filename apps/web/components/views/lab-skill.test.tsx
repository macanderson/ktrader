import { skillBoard, skillDay, skillDayOf } from "@ktrader/core/learning/skill"
import type { SkillRead } from "@ktrader/live/odds-skill"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Skill } from "./lab-skill"

const DAY = 86_400_000
const FIRST = Date.UTC(2026, 9, 1, 12)

/** Ours say 80% where Kalshi says 70%. They come true four times out of five, give or take a little from day to day. */
const days = Array.from({ length: 20 }, (_, n) => {
  const closeTs = FIRST + n * DAY
  const rows = Array.from({ length: 100 }, (_, event) => ({
    ...{ event: `${n}-${event}`, coin: "BTC", closeTs, ts: closeTs - 90_000 },
    ...{ ours: 0.8, kalshi: 0.7, liveliness: 1 },
    won: event < 80 + (n % 3) - 1 ? (1 as const) : (0 as const),
  }))
  return { day: skillDayOf(closeTs), sums: skillDay(rows) }
})
const html = (skill: SkillRead | null) =>
  renderToStaticMarkup(<Skill skill={skill} />)
const rowOf = (page: string, label: string): string =>
  page
    .split("<tr")
    .find((row) => row.includes(`>${label}<`))
    ?.replace(/<[^>]*>/g, " ") ?? ""

describe("where the odds are better", () => {
  it("shows all 21 parts, each with what it needs to be sure and what it is called", () => {
    const page = html({
      ...{ lines: skillBoard(days), version: "engine-1", unsettled: 3 },
      sealedAfter: null,
      days: { from: "2026-10-01", to: "2026-10-20", count: 20 },
    })
    expect(page).toContain("20 days, Oct 1, 2026 to Oct 20, 2026.")
    expect(page).toContain("Left out without a result: 3.")
    expect(page.split('scope="row"')).toHaveLength(23)
    // The state is a word, and not a colour alone.
    expect(rowOf(page, "1 to 2 minutes")).toMatch(/\+0\.0\d+.*±.*Better/)
    expect(rowOf(page, "ETH")).toMatch(/–.*No results/)
  })

  it("says that the contracts of the January test are left out, and only where they are", () => {
    const shown = (sealedAfter: number | null) =>
      html({
        ...{ lines: skillBoard(days), version: "engine-1", unsettled: 0 },
        days: { from: "2026-12-01", to: "2026-12-28", count: 20 },
        sealedAfter,
      })
    expect(shown(Date.UTC(2026, 11, 6))).toContain(
      "Without Bitcoin contracts of 15 minutes or less from Dec 6, 2026 on"
    )
    expect(shown(null)).not.toContain("Without Bitcoin contracts")
  })

  it("shows no number to be sure by where nobody can say one, and not the smaller one of a single question", () => {
    const page = html({
      ...{ lines: skillBoard(days.slice(0, 3)), version: "engine-1" },
      ...{ unsettled: 0, sealedAfter: null },
      days: { from: "2026-10-01", to: "2026-10-03", count: 3 },
    })
    const row = rowOf(page, "1 to 2 minutes")
    expect(row).toMatch(/\+0\.0\d+ .*Unclear/)
    expect(row).not.toContain("±")
  })

  it("says what to wait for when nothing was scored, or when it could not be read", () => {
    const nothing: SkillRead = {
      ...{ lines: skillBoard([]), version: "engine-1" },
      ...{ days: null, unsettled: 0, sealedAfter: null },
    }
    for (const page of [html(nothing), html(null)])
      expect(page).toContain("No whole day yet")
  })
})
