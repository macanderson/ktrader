import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { EdgeGauge, gaugeRange } from "@ktrader/ui/kit/edge-gauge"
import { EdgeVerdict, VERDICT_WORDS } from "@ktrader/ui/kit/edge-verdict"

describe("a bot against its test", () => {
  it("says the verdict in words and with an icon, never with colour alone", () => {
    for (const kind of [
      "ahead",
      "in_line",
      "behind",
      "too_few",
      "no_trades",
      "no_test",
    ] as const) {
      const badge = renderToStaticMarkup(<EdgeVerdict kind={kind} />)
      expect(badge).toContain(VERDICT_WORDS[kind].whole)
      expect(badge).toContain("<svg")
      // The short form still reads out the whole one.
      expect(
        renderToStaticMarkup(<EdgeVerdict kind={kind} words="short" />)
      ).toContain(VERDICT_WORDS[kind].whole)
    }
  })

  it("puts several gauges on one scale that has zero on it", () => {
    const [low, high] = gaugeRange([
      { net: 300, margin: 100 },
      { net: 120, margin: 40 },
      null,
    ])
    expect(low).toBeLessThan(0)
    expect(high).toBeGreaterThan(400)
    expect(gaugeRange([null])).toEqual([-1, 1])
  })

  it("does not let the margin of the first trades squeeze the others", () => {
    const [low, high] = gaugeRange([{ net: 100, margin: 90_000 }], 2_000)
    expect(high - low).toBeLessThan(5_000)
  })

  it("stands the test where it is, and the dot of the bot beside it", () => {
    const gauge = renderToStaticMarkup(
      <EdgeGauge
        live={{ net: 50, margin: 25 }}
        test={{ net: -50, margin: 0 }}
        range={[-100, 100]}
      />
    )
    expect(gauge).toContain("left:75%")
    expect(gauge).toContain("left:25%")
    // Before the first trade there is only the test.
    expect(
      renderToStaticMarkup(
        <EdgeGauge live={null} test={{ net: 0, margin: 0 }} range={[-1, 1]} />
      )
    ).not.toContain("bg-up-mark")
  })
})
