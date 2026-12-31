import type { BotStatus, BotStatusDetails } from "@ktrader/core"
import type { EndedPaperRun } from "@ktrader/core/go-live/ended-paper-runs"
import { withEnded } from "@ktrader/core/go-live/ended-paper-runs"
import {
  countMarket,
  openPaperRecord,
} from "@ktrader/core/go-live/paper-record"
import { CONTRACT, DOLLAR } from "@ktrader/core/units"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { EndedPaperRuns } from "./paper-runs"

vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))

const DAY = 86_400_000
/** Monday 28 December 2026, 2:22 PM in New York. */
const START = Date.UTC(2026, 11, 28, 19, 22)

/** The list with one more run, which made this on one market. */
const ended = (
  before: EndedPaperRun[],
  openedTs: number,
  orders: number,
  pnl: number
) =>
  withEnded(
    before,
    countMarket(openPaperRecord(openedTs), {
      ts: openedTs + DAY,
      closeTs: openedTs + DAY,
      orders,
      qty: orders * 100 * CONTRACT,
      pnl: pnl * DOLLAR,
    }),
    openedTs + 2 * DAY
  )

const shown = (status: BotStatusDetails | null) =>
  renderToStaticMarkup(
    <EndedPaperRuns status={status as (BotStatus & BotStatusDetails) | null} />
  )
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()

describe("the paper runs that ended", () => {
  it("say what each one had shown, the newest first", () => {
    const first = ended([], START, 1_000, 2_000)
    const text = shown({
      endedPaperRuns: ended(first, START + 3 * DAY, 40, -60),
    })
    expect(text).toBe(
      [
        "Paper runs that ended What each one had shown by the time it ended.",
        "Dec 31, 2:22 PM to Jan 2, 2:22 PM",
        "−$60.00 after fees. 40 orders on 1 day. −1.50¢ a contract. Largest fall $60.",
        "Dec 28, 2:22 PM to Dec 30, 2:22 PM",
        "+$2,000.00 after fees. 1,000 orders on 1 day. +2.00¢ a contract. Largest fall $0.",
        "Passed 1,000 orders on 1 day. +2.00¢ a contract. Largest fall $0.",
      ].join(" ")
    )
  })

  it("take no room while there is none, or where the bot does not keep them", () => {
    for (const status of [null, {}, { endedPaperRuns: [] }])
      expect(shown(status)).toBe("")
  })
})
