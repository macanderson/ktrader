import { expect } from "@playwright/test"
import type { Page } from "@playwright/test"

import { accessibilityProblems, seen, test } from "./support"

/** The Research pages with their stand-in data: `lib/lab/experiments/practice.ts`. */
async function open(page: Page, path: string, heading: string) {
  await page.goto(path)
  const main = seen(page.getByRole("main"))
  await expect(main.getByRole("heading", { name: heading })).toBeVisible()
  await expect(main).toContainText("These records are made up for a test.")
  return main
}

async function check(page: Page, name: string): Promise<void> {
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: `test-results/screens/${test.info().project.name}/${name}.png`,
    fullPage: true,
  })
}

test("the experiments are listed, filtered and opened", async ({ page }) => {
  const main = await open(page, "/research?practice", "Start the sample rule")
  await expect(main.getByRole("article")).toHaveCount(5)
  await expect(main).toContainText("5 experiments on 2 subjects")
  await check(page, "research")

  await main.getByLabel("State").selectOption("done")
  await expect(main.getByRole("article")).toHaveCount(3)
  await expect(page).toHaveURL(/state=done/)
  await main.getByLabel("Text").fill("65 cents")
  await main.getByRole("button", { name: "Search", exact: true }).click()
  await expect(main.getByRole("article")).toHaveCount(1)
  await main.getByRole("button", { name: "Clear" }).click()
  await expect(main.getByRole("article")).toHaveCount(5)
  await main.getByLabel("State").selectOption("Refused as a repeat")
  await expect(main.getByRole("article")).toHaveCount(1)
  await expect(main).toContainText("Asked for again once and refused")

  await main.getByRole("link", { name: "Sell the sample rule early" }).click()
  const one = seen(page.getByRole("main"))
  await expect(page).toHaveURL(/experiments\/sample-/)
  // The list stays in the document, hidden, and has the same text.
  await expect(seen(one.getByText("1 in 50, after 4 versions."))).toBeVisible()
  await expect(one).toContainText("The half with quiet days did as well")
  await expect(one).toContainText("Held up")
  await expect(one).toContainText("+0.4% a day, 1.03 times a week")
  await expect(one).toContainText("Sell the sample rule at 65 cents")
  await check(page, "research-experiment")
})

test("an experiment of the old record says where it stood and leads to its study", async ({
  page,
}) => {
  const main = await open(
    page,
    "/research/experiments/sample-old-round-prices-cents?practice",
    "Round prices, the line on 50 cents"
  )
  await expect(main).toContainText(
    "From the old record: notes/sample/old.md, line 12."
  )
  await check(page, "research-old-experiment")
  await main.getByRole("link", { name: "sample-round-prices" }).click()
  await expect(
    seen(page.getByRole("main")).getByRole("heading", { name: "Round prices" })
  ).toBeVisible()
  await seen(page.getByRole("main"))
    .getByRole("link", { name: "1 line of this study" })
    .click()
  await expect(page).toHaveURL(/study=sample-round-prices/)
  const lines = seen(page.getByRole("main"))
  await expect(lines.getByRole("article")).toHaveCount(1)
  await expect(lines).toContainText("Lines of the old record that belong to")
})

test("a filter that nothing fits says so", async ({ page }) => {
  await page.goto("/research?practice&text=nothing-like-this")
  await expect(seen(page.getByRole("main"))).toContainText("No experiment fits")
})

test("the changes say who made them and what came of them", async ({
  page,
}) => {
  await open(page, "/research?practice", "Start the sample rule")
  await seen(page.getByRole("main"))
    .getByRole("link", { name: "Changes" })
    .click()
  await expect(page).toHaveURL(/\/research\/changes/)
  const main = seen(page.getByRole("main"))
  await expect(main.getByRole("article")).toHaveCount(3)
  await expect(main).toContainText("by the shepherd")
  await expect(main).toContainText("Another change came first.")
  await expect(main).toContainText("It sold too late in 4 of 9 made-up rounds.")
  await expect(main).toContainText("+0.3% a day, 1.02 times a week")
  await expect(main).toContainText(
    "+0.21% a day, 1.01 times a week, over 3.5 days and 64 trades"
  )
  await expect(main).toContainText("No reason recorded.")
  await expect(
    main.getByRole("link", { name: "sample-early-exit" })
  ).toHaveAttribute("href", /\/research\/experiments\/sample-early-exit/)
  await main.getByText("Details").click()
  await expect(main.getByText("Sample rule 2, early exit")).toBeVisible()
  await check(page, "research-changes")
})

test("without a database the page says so, and an unknown experiment has no page", async ({
  page,
}) => {
  await page.goto("/research")
  await expect(seen(page.getByRole("main"))).toContainText(
    "No database is connected"
  )
  await page.goto("/research/experiments/nobody?practice")
  await expect(page.getByText("There is no page here")).toBeVisible()
})
