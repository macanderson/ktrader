import { expect } from "@playwright/test"
import type { Locator, Page } from "@playwright/test"

import { ask, openAt } from "./bot.support"
import {
  boxOf,
  expectNoSidewaysScroll,
  main,
  openSample,
  panel,
} from "./news-flow.support"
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

test("the comparison of all bots shows its last column", async ({
  page,
  context,
}) => {
  await ask(context, "compared")
  const bots = await openAt(page, "/bots")
  await expect(
    bots.getByRole("table", { name: "All bots side by side" })
  ).toBeVisible()
  await expect(
    bots.getByRole("table", { name: "What each bot did" })
  ).toBeVisible()
  expect(await cutTables(page)).toEqual([])
  await expectNoSidewaysScroll(page)
})

test("the footer of the Lab's odds comes after everything else", async ({
  page,
}) => {
  await openSample(page, "lab")
  const last = await boxOf(panel(page, "Whose odds are best?"))
  const footer = await boxOf(seen(main(page).locator("footer")))
  expect(footer.y).toBeGreaterThanOrEqual(last.y + last.height)
})

test("the event strip stays close to the call, also in the grid of a contract's page", async ({
  page,
}) => {
  await openSample(page, "up-down")
  const strip = seen(
    main(page).getByRole("complementary", { name: "Next event" })
  )
  await expect(strip).toBeVisible()
  const gap = await strip.evaluate((element) => {
    // The page has a grid around its live part, `grid gap-8` in `views/contract.tsx`. The sample
    // has none, so the box that holds its heading and the live part becomes one.
    const around = element.closest<HTMLElement>(":has(> h1)")
    const next = element.nextElementSibling
    if (!around || !next) throw new Error("Nothing follows the strip.")
    around.style.cssText = "display: grid; gap: 32px"
    return (
      next.getBoundingClientRect().top - element.getBoundingClientRect().bottom
    )
  })
  expect(gap).toBeCloseTo(16)
})
