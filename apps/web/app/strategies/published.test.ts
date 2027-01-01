import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { expect, it } from "vitest"

import { PUBLISHED } from "./published"

it("says of every version of the catalog when it was published, and of nothing else", () => {
  expect(
    Object.keys(PUBLISHED).sort(),
    "Write the moment of a new version into app/strategies/published.ts."
  ).toEqual(STRATEGY_VERSIONS.map(({ id }) => id).sort())
  for (const [id, { at: moment }] of Object.entries(PUBLISHED))
    expect(new Date(moment).toISOString(), id).toBe(
      moment.replace("Z", ".000Z")
    )
  // `WITHOUT_REASON` is closed: a version since then says why it was made.
  expect(
    Object.values(PUBLISHED).filter(({ reason }) => reason === undefined)
  ).toHaveLength(29)
})
