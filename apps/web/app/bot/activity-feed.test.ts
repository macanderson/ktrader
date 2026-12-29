import type { ActivityLine } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { linesFor } from "./activity-feed"

const line = (
  id: string,
  kind: ActivityLine["kind"],
  level: ActivityLine["level"] = "info"
): ActivityLine => ({ id, ts: 1, level, kind, ticker: null, text: id })

describe("the filter of the live log", () => {
  it("shows one kind of line, or everything that went wrong", () => {
    const lines = [
      line("decision", "minute"),
      line("sent", "order"),
      line("refused", "order", "warn"),
      line("failed", "bot", "error"),
    ]
    const ids = (shown: Parameters<typeof linesFor>[1]) =>
      linesFor(lines, shown).map(({ id }) => id)
    expect(ids("all")).toHaveLength(4)
    expect(ids("minute")).toEqual(["decision"])
    expect(ids("order")).toEqual(["sent", "refused"])
    expect(ids("trouble")).toEqual(["refused", "failed"])
  })
})
