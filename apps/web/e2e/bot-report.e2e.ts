/** The report of chosen days on the History tab: `components/bot/period-report.tsx`. */
import { expect } from "@playwright/test"
import type { Locator } from "@playwright/test"

import { ask, looksRight, openAt, panel } from "./bot.support"
import { test } from "./support"

const rowsOf = (report: Locator, table: string): Locator =>
  report.getByRole("table", { name: table }).locator("tbody tr")
const choose = (report: Locator, name: string): Promise<void> =>
  report
    .getByRole("group", { name: "Days of the report" })
    .getByRole("button", { name, exact: true })
    .click()

test("shows what the trades of the chosen days and contracts made", async ({
  context,
  page,
}) => {
  await ask(context, "trading")
  const main = await openAt(page, "/bot?side=paper&tab=history")
  const report = panel(main, "Report")
  const days = rowsOf(report, "Results by day")
  await expect(days).toHaveCount(7)
  await looksRight(page, "bot-report")

  await choose(report, "All trades")
  await expect(page).toHaveURL(/days=all/)
  // The record below it counts every run too, so both say the same.
  const profitOf = (of: Locator) =>
    of.getByText("Profit", { exact: true }).first().locator("xpath=../..")
  // More than the seven days before, once they have been read.
  await expect(days.nth(7)).toBeVisible()
  const words = await profitOf(report).innerText()
  const amount = /[+−-]\$[\d,.]+/.exec(words)?.[0] ?? "no amount"
  await expect(panel(main, "Trade record")).toContainText(amount)

  await choose(report, "Choose days")
  const [first, last] = ["First day", "Last day"].map((name) =>
    report.getByLabel(name, { exact: true })
  )
  if (!first || !last) throw new Error("There are two days.")
  await last.fill("2026-12-26")
  await first.fill("2026-12-25")
  await expect(page).toHaveURL(/days=2026-12-25_2026-12-26/)
  await expect(days).toHaveCount(2)
  await expect(days.first()).toContainText("Dec 26")
  await looksRight(page, "bot-report-days")

  // A link keeps the days, and the contracts narrow the same report.
  await page.reload()
  await expect(days).toHaveCount(2)
  const parts = rowsOf(report, "Results by strategy")
  const every = await parts.count()
  expect(every).toBeGreaterThan(1)
  // The bar above the tab narrows the report and the record under it.
  await main
    .getByRole("group", { name: "Asset", exact: true })
    .getByRole("button", { name: "Ethereum", exact: true })
    .click()
  await expect(parts).toHaveCount(1)
  await expect(parts).toContainText("Ethereum")
  await expect(
    panel(main, "Trade record").getByRole("table", {
      name: "The chosen contracts beside all contracts",
    })
  ).toContainText("All contracts")

  await last.fill("2026-12-24")
  await expect(report).toContainText("It is before the first day.")
  await expect(days).toHaveCount(0)
})

test("says that there was no trade on the chosen days", async ({
  context,
  page,
}) => {
  await ask(context, "trading")
  const main = await openAt(
    page,
    "/bot?side=paper&tab=history&days=2026-01-01_2026-01-02"
  )
  await expect(panel(main, "Report")).toContainText("No trade in this time")
})

/** Trades, profit and fees of one row of `ChoiceSums`, the money in cents. */
async function sumsIn(row: Locator): Promise<number[]> {
  const cells = await row.getByRole("cell").allInnerTexts()
  return cells
    .slice(-3)
    .map((cell) =>
      Math.round(
        Number(cell.replace("−", "-").replace(/[^\d.-]/g, "")) *
          (cell.includes("$") ? 100 : 1)
      )
    )
}

// The newest run, and the record of every run.
for (const [tab, name] of [
  ["run", "Profit and loss"],
  ["history", "Trade record"],
] as const)
  test(`shows one kind of contract, several and all, which add up to the cent: ${name}`, async ({
    context,
    page,
  }) => {
    await ask(context, "trading")
    const main = await openAt(page, `/bot?side=paper&tab=${tab}`)
    const sums = panel(main, name)
      .getByRole("table", {
        name: "The chosen contracts beside all contracts",
      })
      .locator("tbody tr")
    // Nothing is chosen, so there is nothing to stand beside all of them.
    await expect(panel(main, name)).toBeVisible()
    await expect(sums).toHaveCount(0)
    // By strategy: what the bot trades, on the series of each.
    const strategies = main
      .getByRole("table", {
        name:
          tab === "run"
            ? "What each strategy of the run made"
            : "Results by strategy, asset and contract type",
      })
      .locator("tbody tr")
    const all = await strategies.count()

    for (const facet of ["Asset class", "Contract type"]) {
      const group = main.getByRole("group", { name: facet, exact: true })
      const options = await group.getByRole("button").allInnerTexts()
      expect(options.length).toBeGreaterThan(1)
      const choose = async (option: string): Promise<void> => {
        await group.getByRole("button", { name: option, exact: true }).click()
      }

      const parts: number[][] = []
      let rows = 0
      for (const option of options) {
        await choose(option)
        // The server answers with the sums under the name of the choice.
        await expect(sums.first()).toContainText(option)
        await expect(main.getByRole("status")).toHaveCount(0)
        parts.push(await sumsIn(sums.first()))
        const listed = await strategies.count()
        // A run has no table for a single strategy: its sums are those above (`OneRun`).
        const own = tab === "run" && listed === 0 ? 1 : listed
        expect(own).toBeGreaterThan(0)
        expect(own).toBeLessThan(all)
        rows += own
        await choose(option)
        await expect(sums).toHaveCount(0)
      }
      expect(rows).toBe(all)

      // All of them pressed is every contract, chosen one by one.
      for (const option of options) await choose(option)
      for (const option of options)
        await expect(sums.first()).toContainText(option)
      await expect(strategies).toHaveCount(all)
      const every = await sumsIn(sums.last())
      expect(every[0]).toBeGreaterThan(0)
      expect(await sumsIn(sums.first())).toEqual(every)
      expect(
        every.map((_, at) =>
          parts.reduce((sum, part) => sum + (part[at] ?? 0), 0)
        )
      ).toEqual(every)
      await looksRight(
        page,
        `bot-${tab}-by-${facet.toLowerCase().replace(" ", "-")}`
      )
      await main.getByRole("button", { name: "Show all" }).click()
      await expect(sums).toHaveCount(0)
    }
  })
