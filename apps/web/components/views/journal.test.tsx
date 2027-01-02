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

/** The words of the only prediction, cell by cell: contract, combined odds, Kalshi, call, result. */
function cellsOf(
  entry: Partial<Entry>,
  kind: MarketKind,
  call: Side,
  over: Partial<Entry["prediction"]> = {}
): string[] {
  const html = renderToStaticMarkup(
    <JournalView
      data={{
        score: null,
        bins: [],
        picks: undefined,
        tiers: [],
        entries: [
          {
            prediction: { ...called(call), kind, ...over },
            outcome: null,
            ...entry,
          },
        ],
      }}
    />
  )
  // The head of a row is its contract. The table's own head stands before it.
  return (html.match(/<td.*?<\/td>/g) ?? []).map((cell) =>
    cell
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  )
}

/** The words in the last cell, "Result". */
const result = (entry: Partial<Entry>, kind: MarketKind, call: Side): string =>
  cellsOf(entry, kind, call).at(-1) ?? ""

describe("the odds of a prediction", () => {
  const SAID = { model: 0.97, blended: 0.89, market: 0.88 }

  it("are the combined chance of UP, also when the call is to buy DOWN", () => {
    const won = { outcome: { result: "yes" } } as const
    const cells = cellsOf(won, "updown", "no", SAID)
    expect(cells.slice(-4)).toEqual([
      "UP 89%",
      "UP 88%",
      "Buy DOWN",
      "UP , call wrong",
    ])
    // ktrader's own 97% is another number, and no column may pass the combined one off as it.
    expect(cells.join()).not.toContain("97")
    const html = renderToStaticMarkup(
      <JournalView
        data={{
          ...{ score: null, bins: [], picks: undefined, tiers: [] },
          entries: [{ prediction: called("no"), outcome: null }],
        }}
      />
    )
    expect(html).toContain("Combined odds")
    expect(html).not.toMatch(/<th[^>]*>ktrader</)
  })

  it("are those of YES where the contract is not up or down, and missing ones stay missing", () => {
    expect(cellsOf({}, "above", "no", SAID).slice(-4, -1)).toEqual([
      "YES 89%",
      "YES 88%",
      "Buy NO",
    ])
    const none = { model: null, blended: null, market: null }
    expect(cellsOf({}, "updown", "no", none).slice(-4, -2)).toEqual(["–", "–"])
  })
})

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
    expect(result(won, "updown", "yes")).toBe("UP , call right")
    expect(result(won, "updown", "no")).toBe("UP , call wrong")
  })
})
