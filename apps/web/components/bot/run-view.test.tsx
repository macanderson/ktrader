import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import type { RunLedger } from "@/app/bots/api"
import { sampleLedger } from "@/app/kit/sample-ledger"

import { RunTab } from "./run-view"

const MONTHS = "Month by month against the projection"
const ledger = sampleLedger({
  now: Date.parse("2026-12-20T15:00:00Z"),
  side: "paper",
})

const shown = (run: RunLedger["run"]): string =>
  renderToStaticMarkup(
    <RunTab
      bot="paper"
      asked={null}
      onAsked={() => {}}
      ledger={{ ...ledger, run }}
      failed={null}
      onDelete={() => Promise.reject(new Error("Nothing is deleted here."))}
    />
  )

it("shows the months of a run beside their projection", () => {
  expect(shown(ledger.run)).toContain(MONTHS)
})

it("shows a run without its months when the tests could not be read, or when the backend is older than the page", () => {
  if (!ledger.run) throw new Error("The sample has a run.")
  const { months: _months, ...older } = ledger.run
  expect(older).not.toHaveProperty("months")
  for (const run of [older, { ...older, months: null }]) {
    const html = shown(run)
    expect(html).toContain("Profit and loss")
    expect(html).not.toContain(MONTHS)
  }
})
