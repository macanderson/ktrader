import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { DirectionMark, directionOf } from "@ktrader/ui/kit/direction"

const mark = (amount: number): string =>
  renderToStaticMarkup(<DirectionMark direction={directionOf(amount)} />)

describe("the mark next to an amount", () => {
  it("points up for more than nothing and down for less", () => {
    expect(mark(1)).toContain("<path")
    expect(mark(-1)).toContain("<path")
    expect(mark(1)).not.toBe(mark(-1))
  })

  it("is not there for nothing, because a bar before $0.00 reads like a minus", () => {
    expect(mark(0)).toBe("")
    expect(mark(-0)).toBe("")
  })
})
