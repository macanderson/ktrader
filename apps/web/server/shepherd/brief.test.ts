import { FAVORITES } from "@ktrader/core/rules/favorites"
import { priceFromCents } from "@ktrader/core/units"
import { startJudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import {
  readCandidateList,
  writeCandidateDown,
} from "@ktrader/live/candidate-store"
import {
  candidateTestsDocument,
  startCandidateTests,
} from "@ktrader/live/candidate-tests"
import { systemClock } from "@ktrader/live/clock"
import { seriesOfMarket } from "@ktrader/live/strategies"
import { saveFirstDays } from "@ktrader/live/testing/candidate-days"
import { expect, it } from "vitest"

import { NOW, OWNER, testTools } from "../testing/tools"

import { readBrief } from "./brief"

const MINUTE = 60_000

it("names a rule that earned its place, also one that is older than the rules it lists", async () => {
  const tools = testTools()
  await saveFirstDays(tools.store)
  for (let i = 0; i <= 20; i++) {
    const price = { ...FAVORITES.filters.price, min: 70 + i }
    const written = await writeCandidateDown(
      tools.store,
      {
        rule: { ...FAVORITES, filters: { ...FAVORITES.filters, price } },
        series: seriesOfMarket("updown").slice(1, 2),
        claim: `Claim ${i + 1}`,
        line: priceFromCents(1),
        by: { kind: "agent", id: OWNER.userId },
      },
      () => NOW + i
    )
    expect(written).toMatchObject({ ok: true })
  }
  const [oldest] = (await readCandidateList(tools.store)).entries
  if (!oldest) throw new Error("No rule was written down.")
  const start = startJudgedCandidate(oldest, null)
  const ts = NOW + 20 * MINUTE
  await candidateTestsDocument.save(tools.store, {
    ...startCandidateTests(),
    through: Date.UTC(2026, 11, 30),
    judged: [
      {
        ...start,
        last: ts,
        test: { parts: start.test.parts.map(() => 50), seen: 9, refused: 0 },
        earned: { ts, found: 0, isNew: true, wealth: 50, bar: 40 },
      },
    ],
  })

  const brief = await readBrief(
    { viewer: OWNER, tools, via: "shepherd", conversation: "wake-1" },
    { ...systemClock, now: tools.now }
  )

  const told = brief.find(({ capability }) => capability === "candidates_list")
  expect(told).toMatchObject({ ok: true })
  expect(told?.text).toContain('"earnedPlaces":[1]')
  expect(told?.text).toContain('"claim":"Claim 21"')
  expect(told?.text).not.toContain('"claim":"Claim 1"')
})
