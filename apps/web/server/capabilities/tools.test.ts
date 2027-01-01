import { countAnswers, noAnswers } from "@ktrader/live/jobs/kalshi"
import { afterEach, expect, it, vi } from "vitest"

import { OWNER } from "../testing/tools"

import { openTools } from "./tools"

afterEach(() => vi.unstubAllGlobals())

it("counts what a job asks Kalshi through a capability, and nothing for a page", async () => {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(
      // Being sent away for an hour is as good as a no, so it is asked once.
      new Response("{}", { status: 429, headers: { "retry-after": "3600" } })
    )
  )
  const { rest } = openTools(OWNER)
  const ask = () =>
    expect(rest.event("KXBTC15M-ANY")).rejects.toMatchObject({ status: 429 })
  const answers = noAnswers()
  await countAnswers(answers, ask)
  await ask()
  expect(answers).toEqual({
    ...noAnswers(),
    capabilities: { asked: 1, refused: 1 },
  })
})
