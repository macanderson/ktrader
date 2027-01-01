import { expect, it } from "vitest"

import { followedWords, growthWords, placeWords, timesWords } from "./words"

it("says a growth with its sign, a day and a week", () => {
  expect(growthWords(10)).toBe("+10% a day, 1.95 times a week")
  expect(growthWords(-1.234)).toBe("-1.23% a day, 0.92 times a week")
  expect(growthWords(0)).toBe("0% a day, 1.00 times a week")
})

it("says what followed, where an old one stood and how often one was asked for", () => {
  expect(followedWords({ kind: "version", what: "sample@2" })).toBe(
    "A strategy version: sample@2"
  )
  expect(followedWords({ kind: "nothing" })).toBe("Nothing")
  expect(
    placeWords({ file: "notes/old.md", line: 12, date: "2026-12-24" })
  ).toBe("notes/old.md, line 12")
  expect([timesWords(1), timesWords(3)]).toEqual(["once", "3 times"])
})
