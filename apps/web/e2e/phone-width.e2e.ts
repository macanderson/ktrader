import { expect } from "@playwright/test"
import type { Locator, Page } from "@playwright/test"

import { expectNoSidewaysScroll, main, openSample } from "./news-flow.support"
import { openPractice, seen, statusBar, test, UP_DOWN } from "./support"

/**
 * What a phone of 375 pixels must show whole. Nothing here makes a page wider than the screen, so
 * `expectNoSidewaysScroll` alone passes: a table scrolls in a box of its own and its last column,
 * the one that matters most, is then cut off, and a word that is cut ends in three dots.
 */
const NARROW = { width: 375, height: 812 }

test.skip(
  () => test.info().project.name !== "phone",
  "A desktop has room for all of it."
)

test.beforeEach(({ page }) => page.setViewportSize(NARROW))

/** The words of each element inside that hides a part of them. */
const cutWords = (within: Locator): Promise<(string | null)[]> =>
  within.evaluate((box) =>
    [...box.querySelectorAll(".truncate")]
      .filter((one) => one.checkVisibility())
      .filter((one) => one.scrollWidth > one.clientWidth)
      .map((one) => one.textContent)
  )

/** The names of the tables inside that are wider than the box that cuts them off. */
const cutTables = (page: Page): Promise<(string | null)[]> =>
  main(page).evaluate((box) =>
    [...box.querySelectorAll("table")]
      .filter((table) => table.checkVisibility())
      .filter(
        ({ parentElement: around }) =>
          around !== null &&
          getComputedStyle(around).overflowX !== "visible" &&
          around.scrollWidth > around.clientWidth
      )
      .map(({ caption }) => caption?.textContent ?? null)
  )

test("the status bar says in full where its prices come from", async ({
  page,
}) => {
  await openPractice(page, UP_DOWN)
  const bar = statusBar(page)
  await expect(
    seen(bar.getByText("Practice data", { exact: true }))
  ).toBeVisible()
  await expect(bar.getByRole("timer")).toBeVisible()
  expect(await cutWords(bar)).toEqual([])
  await expectNoSidewaysScroll(page)
})

for (const sample of ["flow", "journal", "bot"])
  test(`every table of ${sample} shows its last column`, async ({ page }) => {
    await openSample(page, sample)
    await expect(seen(main(page).getByRole("table")).first()).toBeVisible()
    expect(await cutTables(page)).toEqual([])
    expect(await cutWords(main(page))).toEqual([])
    await expectNoSidewaysScroll(page)
  })
