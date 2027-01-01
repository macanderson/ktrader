import { FAVORITES } from "@ktrader/core/rules/favorites"
import { priceFromCents } from "@ktrader/core/units"
import { writeCandidateDown } from "@ktrader/live/candidate-store"
import { seriesOfMarket } from "@ktrader/live/strategies"
import { saveFirstDays } from "@ktrader/live/testing/candidate-days"
import { expect, it } from "vitest"

import { invoke } from "../../server/capabilities/invoke"
import { NOW, OWNER, testTools } from "../../server/testing/tools"

import { readCandidates, rulesBeforeOf } from "./candidates"

it("has what the capability answers, ten rules at a time", async () => {
  const tools = testTools()
  await saveFirstDays(tools.store)
  const series = seriesOfMarket("updown").slice(1, 2)
  for (let i = 1; i <= 11; i++) {
    const written = await writeCandidateDown(
      tools.store,
      {
        // Another price each time: a rule is written down once.
        rule: {
          ...FAVORITES,
          filters: {
            ...FAVORITES.filters,
            price: { ...FAVORITES.filters.price, min: 70 + i },
          },
        },
        series,
        claim: `Claim ${i}`,
        line: priceFromCents(1),
        by: { kind: "agent", id: OWNER.userId },
      },
      () => NOW + i
    )
    expect(written).toMatchObject({ ok: true })
  }
  const first = await readCandidates(null, { tools, caller: "person" })
  const answered = await invoke(
    "candidates_list",
    { most: 10 },
    { viewer: OWNER, tools, via: "mcp", conversation: null }
  )
  expect(answered).toMatchObject({ value: { value: first } })
  expect(first.candidates.map(({ claim }) => claim)).toEqual(
    Array.from({ length: 10 }, (_, i) => `Claim ${11 - i}`)
  )
  const second = await readCandidates(rulesBeforeOf(String(first.older)), {
    tools,
    caller: "person",
  })
  expect(second.candidates.map(({ claim }) => claim)).toEqual(["Claim 1"])
  expect(second.older).toBeNull()
})

it("takes nothing from the address but a place that has older ones", () => {
  expect(rulesBeforeOf("12")).toBe(12)
  for (const wrong of [undefined, "", "1", "0", "-3", "1e3", "2.5", ["4"]])
    expect(rulesBeforeOf(wrong)).toBeNull()
})
