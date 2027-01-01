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
