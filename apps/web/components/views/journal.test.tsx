import type { MarketKind, Side } from "@ktrader/core"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { samplePredictions } from "@/app/kit/samples"

import { type JournalData, JournalView } from "./journal"

type Entry = JournalData["entries"][number]
/** A prediction that called this side. */
function called(side: Side): Entry["prediction"] {
  for (const { prediction } of samplePredictions)
    if (prediction.verdict.kind === "trade" && prediction.verdict.side === side)
      return prediction
  throw new Error(`no sample called ${side}`)
}

/** The words in the last cell of the only prediction, "Result". */
function result(entry: Partial<Entry>, kind: MarketKind, call: Side): string {
  const html = renderToStaticMarkup(
    <JournalView
      data={{
        score: null,
        bins: [],
        picks: undefined,
        tiers: [],
        entries: [
          {
            prediction: { ...called(call), kind },
            outcome: null,
            ...entry,
          },
        ],
      }}
    />
  )
  const cells = html.match(/<td.*?<\/td>/g) ?? []
  return (cells.at(-1) ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

describe("the result of a prediction", () => {
  it("says what a contract paid that was settled between yes and no, neither right nor wrong", () => {
    for (const call of ["yes", "no"] as const) {
      expect(result({ payout: 4_000 }, "updown", call)).toBe(
        "Settled at $0.40 for each UP contract"
      )
      expect(result({ payout: 4_000 }, "above", call)).toBe(
        "Settled at $0.40 for each YES contract"
      )
    }
  })

  it("is open, held back, right, or wrong otherwise", () => {
    expect(result({}, "updown", "yes")).toBe("Open")
    // What it paid is a result too.
    expect(result({ held: true, payout: 4_000 }, "updown", "yes")).toBe(
      "Held back"
    )
    const won = { outcome: { result: "yes" } } as const
    expect(result(won, "updown", "yes")).toBe("UP , right")
    expect(result(won, "updown", "no")).toBe("UP , wrong")
  })
})
