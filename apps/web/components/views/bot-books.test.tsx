import { booksAgreement } from "@ktrader/core/records/books-check"
import type { BooksDay } from "@ktrader/core/records/books-check"
import { CONTRACT, DOLLAR } from "@ktrader/core/units"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import type { BooksReading } from "@/app/bot/api"

import { BooksPanel } from "./bot-books"

vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))

type Ready = Extract<BooksReading, { state: "ready" }>

/** The words of the panel in the order they are read. */
const words = (
  books: BooksReading | null,
  side: "real" | "paper" = "real",
  failed: string | null = null
): string =>
  renderToStaticMarkup(<BooksPanel books={books} side={side} failed={failed} />)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")

const COMPARED = Date.UTC(2026, 11, 30, 8, 18)
const day = (over: Partial<BooksDay>): BooksDay => ({
  ...{ day: "2026-12-29", comparedTs: COMPARED, orders: 7, markets: 4 },
  ...{ runs: 2, unfollowed: 0 },
  ...{ waiting: 0, totals: null, differences: [], more: 0 },
  ...over,
})
const ready = (days: BooksDay[], over: Partial<Ready> = {}): BooksReading => ({
  ...{ state: "ready", days, cash: null, problem: null },
  agreement: booksAgreement(days),
  ...over,
})

describe("the check against Kalshi", () => {
  it("says when the books were last compared, and that a day has no difference", () => {
    const text = words(ready([day({})]))
    expect(text).toContain(
      "agree with the account at Kalshi up to Dec 29. Last compared Dec 30, 3:18 AM"
    )
    expect(text).toMatch(/Dec 29 Both sides agree 7 4 2/)
    expect(text).not.toContain("What differs")
  })

  it("shows both sides of what differs", () => {
    const text = words(
      ready([
        day({
          differences: [
            {
              ...{ kind: "contracts", ticker: "SOME-MARKET", orderId: "o-1" },
              ...{ booked: null, kalshi: 10 * CONTRACT },
            },
            {
              ...{ kind: "fee", ticker: null, orderId: null },
              ...{ booked: 1 * DOLLAR, kalshi: 2 * DOLLAR },
            },
            {
              ...{ kind: "profit", ticker: "M", orderId: null, runId: "r1" },
              ...{ booked: 6 * DOLLAR, kalshi: -4 * DOLLAR },
            },
          ],
        }),
      ])
    )
    expect(text).toMatch(
      /SOME-MARKET Dec 29\. Order o-1 Contracts that filled None 10 contracts /
    )
    expect(text).toMatch(/All of the day together Dec 29 Fee \$1\.00 \$2\.00/)
    expect(text).toMatch(
      /M Dec 29\. Run r1 Profit of the run on this day \$6\.00 −\$4\.00/
    )
    expect(text).toContain("3 differences")
  })

  it("names the cash of the account, and why a try failed", () => {
    const text = words(
      ready([], {
        cash: { ts: COMPARED, booked: DOLLAR, kalshi: 2 * DOLLAR },
        problem: "There is no API key.",
      })
    )
    expect(text).toContain("The cash differs.")
    expect(text).toContain(
      "The last try could not compare anything. There is no API key."
    )
  })

  it("compares results and profit on paper, where no order is at Kalshi", () => {
    const text = words(ready([day({ orders: 0 })]), "paper")
    // The two things that the job compares, and no more.
    expect(text).toContain(
      "The results in the trade record and what each run made"
    )
    expect(text).toContain("the results that Kalshi published")
    expect(text).not.toContain("Orders")
  })

  it("says so while nothing was compared, and when it cannot be read", () => {
    expect(words(ready([]))).toContain("Nothing compared yet")
    expect(words({ state: "unreachable" })).toContain("could not be read")
    expect(words(null, "real", "Sign in again.")).toContain("Sign in again.")
    expect(words(null)).not.toContain("could not be read")
  })
})
