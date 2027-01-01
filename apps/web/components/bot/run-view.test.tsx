import { renderToStaticMarkup } from "react-dom/server"
import type { ContractChoice } from "@ktrader/kalshi/contract-choice"
import { EVERY_CONTRACT } from "@ktrader/kalshi/contract-choice"
import { beforeEach, expect, it, vi } from "vitest"

import { NO_STRATEGY } from "@/app/bots/against-words"
import type { RunLedger } from "@/app/bots/api"
import { sampleLedger } from "@/app/kit/sample-ledger"

import { RunTab } from "./run-view"

/** What the server answers the tab when it asks about some contracts. */
const server = vi.hoisted(() => ({
  asked: [] as string[],
  value: null as unknown,
}))
vi.mock("@/lib/fresh", () => ({
  useLater: (path: string) => {
    server.asked.push(path)
    return { value: server.value, problem: null, again: () => {} }
  },
}))
beforeEach(() => {
  server.asked = []
  server.value = null
})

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

const EURO: ContractChoice = { class: [], asset: ["EURUSD"], kind: [] }

const narrowed = (choice: ContractChoice, asked: string | null = null) =>
  renderToStaticMarkup(
    <RunTab
      bot="paper"
      asked={asked}
      onAsked={() => {}}
      ledger={ledger}
      failed={null}
      onDelete={() => Promise.reject(new Error("Nothing is deleted here."))}
      choice={choice}
    />
  )

/** The sample's run as the server tells it of some contracts: one trade over and one open, beside all of the run. */
function answer(changes: Partial<NonNullable<RunLedger["run"]>> = {}) {
  if (!ledger.run) throw new Error("The sample has a run.")
  const { totals } = ledger.run
  const one = {
    ...totals,
    stats: { ...totals.stats, settled: 1 },
    open: { trades: 1, paid: 500_000 },
  }
  const run = { ...ledger.run, totals: one, every: totals, ...changes }
  server.value = { ...ledger, run }
  return run
}

const cellsOf = (html: string, row: string): string[] => {
  const line = html.split("<tr").find((tr) => tr.includes(`>${row}<`)) ?? ""
  return line
    .split("<td")
    .slice(1)
    .map((cell) => cell.replace(/^[^>]*>/, "").replace(/<[^>]*>/g, ""))
}

it("asks the server about the chosen contracts, and shows nothing of all of them until it has answered", () => {
  expect(narrowed(EURO)).not.toContain("Profit and loss</")
  expect(server.asked).toEqual(["/api/bots/run?bot=paper&asset=EURUSD"])
  narrowed(EURO, "sample-run-before")
  expect(server.asked.at(-1)).toBe(
    "/api/bots/run?bot=paper&asset=EURUSD&run=sample-run-before"
  )
  server.asked = []
  narrowed(EVERY_CONTRACT)
  expect(server.asked).toEqual([])
})

it("shows the sums of the choice beside all, each trade counted as the tile below counts it", () => {
  const run = answer()
  const html = narrowed(EURO)
  expect(cellsOf(html, "Euro")[0]).toBe("2")
  const all = run.totals.open.trades + (run.every?.stats.settled ?? 0)
  expect(cellsOf(html, "All contracts")[0]).toBe(
    (all - 1 + (run.every?.open.trades ?? 0)).toLocaleString("en-US")
  )
  expect(html).toContain("1 open for")
})

it("does not pass a backend older than the page off as narrowed", () => {
  const { every: _every, ...older } = answer()
  server.value = { ...ledger, run: older }
  expect(narrowed(EURO)).toContain("The runs cannot be narrowed yet")
})

it("leads back to the newest run from an older one that is narrowed", () => {
  const run = answer({ id: "sample-run-before" })
  expect(run.id).not.toBe(ledger.runs[0]?.id)
  expect(narrowed(EURO, run.id)).toContain(">Newest run</button>")
})

it("says that the run has no strategy for the chosen contracts, and no fault that did not happen", () => {
  const run = answer({ against: "no_strategy", months: null })
  server.value = {
    ...ledger,
    run,
    runs: ledger.runs.map((one) => ({ ...one, against: "no_strategy" })),
  }
  const html = narrowed(EURO)
  expect(html).toContain(NO_STRATEGY)
  expect(html).not.toContain("could not be read")
  expect(html).not.toContain("had no test")
  expect(html).not.toContain("Trades found")
  // The list of runs says the same of the same run.
  expect(html).toContain("No strategy")
  expect(html).not.toContain("Not known")
})
