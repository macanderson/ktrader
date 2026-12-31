import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { AgainstTestChart } from "@ktrader/ui/kit/against-test-chart"

const DOLLAR = 1_000_000
const day = (n: number) => Date.UTC(2026, 11, n, 17)
const points = [
  { ts: day(1), made: -2 * DOLLAR, promised: 3 * DOLLAR },
  { ts: day(2), made: 1 * DOLLAR, promised: 5 * DOLLAR },
]

describe("what was made beside what the tests promised", () => {
  it("says both sums of the newest day, and every day in its table", () => {
    const markup = renderToStaticMarkup(
      <AgainstTestChart points={points} label="Paper money" />
    )
    const caption = /<figcaption.*?<\/figcaption>/.exec(markup)?.[0] ?? ""
    for (const text of ["Made", "+$1.00", "Its tests promised", "+$5.00"])
      expect(caption).toContain(text)
    expect(markup).toContain(
      'aria-valuetext="Dec 2: made +$1.00, the tests promised +$5.00"'
    )
    // The gap of the first day.
    expect(markup).toContain("−$5.00")
  })

  it("shows a single day as two dots, and nothing without one", () => {
    const [one] = points
    const dots = (markup: string) => markup.split("rounded-full ring-2").length
    const draw = (some: typeof points) =>
      renderToStaticMarkup(<AgainstTestChart points={some} label="Paper" />)
    expect(dots(draw(one ? [one] : []))).toBe(3)
    expect(dots(draw(points))).toBe(1)
    expect(draw([])).toBe("")
  })
})
