import { STRATEGIES } from "@ktrader/core/strategy/catalog"
import { expect } from "@playwright/test"
import type { Locator, Page } from "@playwright/test"

import { expectNoSidewaysScroll } from "./news-flow.support"
import { accessibilityProblems, seen, test } from "./support"

/**
 * The tabs of the Lab. The experiments are the stand-in data of `lib/lab/experiments/practice.ts`,
 * and the strategies are those of the catalog. The odds are in `journal-lab.e2e.ts`.
 */
async function settled(page: Page): Promise<Locator> {
  const main = seen(page.getByRole("main"))
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("Lab")
  await expect(main.getByRole("status")).toHaveCount(0)
  return main
}

async function open(page: Page, path: string): Promise<Locator> {
  await page.goto(path)
  return settled(page)
}

async function looksRight(page: Page, name: string): Promise<void> {
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: `test-results/screens/${test.info().project.name}/${name}.png`,
    fullPage: true,
  })
}

const tab = (page: Page, name: string): Locator =>
  seen(page.getByRole("navigation", { name: "Lab" })).getByRole("link", {
    name,
    exact: true,
  })

test("the experiments are listed newest first, and stay in the Lab", async ({
  page,
}) => {
  const main = await open(page, "/lab?practice")
  await expect(main).toContainText("These records are made up for a test.")
  await expect(tab(page, "Experiments")).toHaveAttribute("aria-current", "page")
  const rows = main.getByRole("article")
  await expect(rows.getByRole("heading")).toHaveText([
    "Start the sample rule a minute later",
    "The sample rule in wide books",
    "Sell the sample rule early",
    "Round prices",
    "Round prices, the line on 50 cents",
  ])
  for (const [index, state] of [
    "Registered",
    "Running",
    "Held up",
    "Did not hold up",
    "Did not hold up",
  ].entries())
    await expect(rows.nth(index)).toContainText(state)
  await looksRight(page, "lab-experiments")

  await main.getByLabel("State").selectOption("done")
  await expect(rows).toHaveCount(3)
  await expect(page).toHaveURL(/\/lab\?state=done&practice=$/)
  await main.getByRole("link", { name: "Sell the sample rule early" }).click()
  await expect(page).toHaveURL(
    /\/lab\/experiments\/sample-early-exit\?practice=$/
  )
  const one = await settled(page)
  // The list has the same texts, and stays in the document, hidden.
  await expect(
    one.getByRole("heading", { level: 2, name: "Sell the sample rule early" })
  ).toBeVisible()
  await expect(seen(one.getByText("1 in 50, after 4 versions."))).toBeVisible()
  await looksRight(page, "lab-experiment")
  await one.getByRole("link", { name: "All experiments" }).click()
  await expect(page).toHaveURL(/\/lab\?practice=$/)
})

test("without a database the Lab says so, and its tabs go on working", async ({
  page,
}) => {
  const main = await open(page, "/lab")
  await expect(main).toContainText("No database is connected")
  await tab(page, "Strategies").click()
  await expect(page).toHaveURL(/\/lab\/strategies$/)
  await expect((await settled(page)).getByRole("article")).toHaveCount(
    STRATEGIES.length
  )
})

test("an experiment or a strategy that does not exist has no page", async ({
  page,
}) => {
  for (const path of [
    "/lab/experiments/nobody?practice",
    "/lab/strategies/nobody",
  ]) {
    await page.goto(path)
    await expect(seen(page.getByText("There is no page here"))).toBeVisible()
  }
})

test("the strategies are those of the catalog, each with its versions", async ({
  page,
}) => {
  const main = await open(page, "/lab/strategies")
  await expect(main.getByRole("article").getByRole("heading")).toHaveText(
    STRATEGIES.map(({ name }) => name)
  )
  await looksRight(page, "lab-strategies")

  await main.getByRole("link", { name: "Learned odds", exact: true }).click()
  await expect(page).toHaveURL(/\/lab\/strategies\/learned-odds$/)
  const one = await settled(page)
  await expect(
    one.getByRole("heading", { level: 2, name: "Learned odds" })
  ).toBeVisible()
  const versions = STRATEGIES.find(({ id }) => id === "learned-odds")?.versions
  await expect(one.getByRole("link", { name: /^Tests and runs/ })).toHaveCount(
    versions?.length ?? 0
  )
  await expect(
    one.getByRole("link", { name: "Tests and runs of version 1", exact: true })
  ).toHaveAttribute("href", "/strategies/learned-odds@1")
  await looksRight(page, "lab-strategy")
})

test("the tabs work with the keyboard at 375 pixels, and no page is wider", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await open(page, "/lab")
  await expectNoSidewaysScroll(page)
  await tab(page, "Experiments").focus()
  /** Enter opens the tab that has the focus, and the focus stays on it. */
  const enter = async (name: string, path: string): Promise<void> => {
    await expect(tab(page, name)).toBeFocused()
    await expect(tab(page, name)).toBeInViewport({ ratio: 0.99 })
    await page.keyboard.press("Enter")
    await expect(page).toHaveURL(new RegExp(`${path}$`))
    await settled(page)
    await expect(tab(page, name)).toHaveAttribute("aria-current", "page")
    await expect(tab(page, name)).toBeFocused()
    await expectNoSidewaysScroll(page)
  }
  await page.keyboard.press("Tab")
  await enter("Strategies", "/lab/strategies")
  await looksRight(page, "lab-375-strategies")
  await page.keyboard.press("Tab")
  await enter("Odds", "/lab/odds")
  await looksRight(page, "lab-375-odds")
  await page.keyboard.press("Shift+Tab")
  await page.keyboard.press("Shift+Tab")
  await enter("Experiments", "/lab")
  for (const path of [
    "/lab?practice",
    "/lab/experiments/sample-early-exit?practice",
    "/lab/strategies/learned-odds",
  ]) {
    await open(page, path)
    await expectNoSidewaysScroll(page)
  }
})
