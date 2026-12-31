import { expect, it } from "vitest"

import { reportParts } from "./instructions"

it("cuts a report into its parts, whatever marks a model puts around their names", () => {
  expect(
    reportParts(
      "**Money:** $4.20 since then.\nPaper made less.\n\n## Changes\nNone.\n\nTo build: a source for silver."
    )
  ).toEqual([
    { name: "Money", text: "$4.20 since then.\nPaper made less." },
    { name: "Changes", text: "None." },
    { name: "To build", text: "a source for silver." },
  ])
})

it("keeps words that stand before the first part, and a sentence that only begins like one", () => {
  expect(reportParts("A quiet day.\nMoney: $1.\nYou are right.")).toEqual([
    { name: null, text: "A quiet day." },
    { name: "Money", text: "$1.\nYou are right." },
  ])
  expect(reportParts("No parts at all.")).toEqual([
    { name: null, text: "No parts at all." },
  ])
  expect(reportParts("")).toEqual([])
})
