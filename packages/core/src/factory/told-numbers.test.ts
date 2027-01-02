import { describe, expect, it } from "vitest"

import { EXAMPLE } from "../models/testing"
import { RAW_SUFFIX, toldNumbers } from "./told-numbers"

const END = 60_000
const [input] = EXAMPLE.form.inputs.filter(({ of }) => of === "market")

describe("the numbers that a program is told", () => {
  it("are of a second before the bar ended, however many rows its end has", () => {
    const numbers = toldNumbers()
    const column = input?.column ?? ""
    const row = (ts: number, value: number) => ({
      ts,
      ticker: "T",
      registry: EXAMPLE.registry.id,
      values: { [column]: value, [column + RAW_SUFFIX]: value },
    })
    const seen = () => numbers.rows(EXAMPLE, "T", null, END).market?.value[0]
    numbers.hear([row(END - 1_000, 1), row(END, 2)])
    expect(seen()).toBe(1)
    numbers.hear([row(END, 3)])
    expect(seen()).toBe(1)
  })
})
