import { expect } from "@playwright/test"
import type { Page } from "@playwright/test"

import { accessibilityProblems, seen, test } from "./support"

/** The page of the shepherd's reports: `components/views/shepherd.tsx`. */
async function open(page: Page, path: string, name: string) {
  await page.goto(path)
  const main = seen(page.getByRole("main"))
  await expect(main.getByRole("heading", { name: "Reports" })).toBeVisible()
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: `test-results/screens/${test.info().project.name}/${name}.png`,
    fullPage: true,
  })
  return main
}

test("without its setting the shepherd is off, and the page says how to switch it on", async ({
  page,
}) => {
  const main = await open(page, "/shepherd", "shepherd-off")
  await expect(main).toContainText("SHEPHERD_WAKE_LIMIT_USD")
  await expect(main).toContainText("No report yet")
  await expect(main).toContainText("No rule on trial yet")
})

test("the newest report is open, and a press opens another", async ({
  page,
}) => {
  const main = await open(page, "/kit/shepherd", "shepherd")
  await expect(main.getByText("Nothing today.")).toBeVisible()
  const quiet = main.getByText("I changed nothing.")
  await expect(quiet).toBeHidden()
  await main.getByText("No changes, $0.41").click()
  await expect(quiet).toBeVisible()
})

test("a press on a rule on trial shows its rule and its numbers", async ({
  page,
}) => {
  await page.goto("/kit/shepherd")
  const main = seen(page.getByRole("main"))
  const needs = main.getByText("Needs 164")
  await expect(needs).toBeHidden()
  await main.getByText("On trial, 36% of the way").click()
  await expect(needs).toBeVisible()
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: `test-results/screens/${test.info().project.name}/shepherd-rules.png`,
    fullPage: true,
  })
})
