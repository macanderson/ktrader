import { describe, expect, it } from "vitest"

import { noRowsWords } from "./no-rows"

describe("a page of the journal without rows", () => {
  it("never says that nothing was written while there is an older page", () => {
    for (const show of ["scored", "calls", "all"] as const)
      for (const before of [null, "cursor"])
        expect(noRowsWords({ show, before }, { older: "cursor" })).toBe(
          "There is no prediction of this kind on these days. There may be older ones: choose Older."
        )
  })

  it("says after the last older page that there are no more", () => {
    expect(
      noRowsWords({ show: "calls", before: "cursor" }, { older: null })
    ).toBe("There are no older predictions of this kind.")
  })

  it("says that nothing was written yet when the only page is empty", () => {
    const first = { before: null }
    expect(noRowsWords({ show: "all", ...first }, { older: null })).toBe(
      "No prediction of this kind has been written yet."
    )
    expect(noRowsWords({ show: "calls", ...first }, { older: null })).toMatch(
      /has not said buy yet/
    )
  })
})
