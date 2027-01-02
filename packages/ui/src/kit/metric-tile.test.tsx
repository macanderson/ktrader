import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { MetricRow, MetricTile, VerdictMark } from "@ktrader/ui/kit/metric-tile"

vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))

const words = (element: React.ReactElement): string =>
  renderToStaticMarkup(element)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()

const tile = (
  given: Partial<React.ComponentProps<typeof MetricTile>>
): React.ReactElement => (
  <MetricTile
    label="Profit"
    value="+$5.84"
    verdict="better"
    change="+$1.60"
    against="the 7 days before"
    line={[1, 2, 3]}
    {...given}
  />
)

describe("a verdict", () => {
  it("is a word with an icon, not only a colour", () => {
    for (const [verdict, word] of [
      ["better", "Better"],
      ["worse", "Worse"],
      ["same", "Same"],
      ["more", "More"],
      ["less", "Less"],
    ] as const) {
      const markup = renderToStaticMarkup(<VerdictMark verdict={verdict} />)
      expect(markup).toContain(word)
      expect(markup).toContain("<svg")
    }
  })
})

describe("a metric tile", () => {
  it("says the number, which way it went, by how much and against what", () => {
    expect(words(tile({}))).toBe(
      "Profit +$5.84 Better +$1.60 than vs the 7 days before"
    )
    // What the number means stands behind its icon.
    expect(words(tile({ explain: "After fees." }))).toContain("After fees.")
  })

  it("names no amount for a number that stayed the same", () => {
    expect(words(tile({ verdict: "same", change: "$0.00" }))).toBe(
      "Profit +$5.84 Same than vs the 7 days before"
    )
  })

  it("says why there is no verdict, in the words of the page or its own", () => {
    const alone = { verdict: null, change: null }
    expect(words(tile(alone))).toBe("Profit +$5.84 Nothing to compare with")
    expect(words(tile({ ...alone, alone: "Since the first trade" }))).toBe(
      "Profit +$5.84 Since the first trade"
    )
  })

  it("says that a number is not known, and draws no line without a value", () => {
    const markup = renderToStaticMarkup(
      tile({ value: null, verdict: null, change: null, line: [null, null] })
    )
    expect(markup).toContain("not known yet")
    expect(markup).not.toContain("<path")
  })

  it("is a term and its number in a list", () => {
    const markup = renderToStaticMarkup(<MetricRow>{tile({})}</MetricRow>)
    expect(markup).toMatch(/^<dl[^>]*><div[^>]*><dt/)
    expect(markup).toMatch(/<\/dt><dd/)
  })
})
