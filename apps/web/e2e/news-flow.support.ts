import { expect } from "@playwright/test"
import type { Locator, Page, TestInfo } from "@playwright/test"

import { openPractice, seen } from "./support"

/** The part of the page under the navigation. */
export const main = (page: Page): Locator => seen(page.getByRole("main"))

/** A titled block of the page, by its heading. */
export const panel = (page: Page, title: string | RegExp): Locator =>
  main(page)
    .locator("section")
    .filter({
      has: page.getByRole("heading", { level: 2, name: title, exact: true }),
    })

/**
 * Opens a page of the gallery: a view with made-up samples and a clock that
 * stands still. The gallery says on every page that nothing in it is real.
 * The bar above it runs in practice mode, so no exchange is asked for prices.
 */
export async function openSample(page: Page, name: string): Promise<void> {
  await openPractice(page, `/kit/${name}`)
  await expect(
    main(page).getByText("Everything here is a made-up sample.")
  ).toBeVisible()
}

/** Nothing sticks out to the side: the page itself never scrolls sideways. */
export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const { content, screen } = await page.evaluate(() => ({
    content: document.documentElement.scrollWidth,
    screen: document.documentElement.clientWidth,
  }))
  expect(content, "the page is wider than the screen").toBeLessThanOrEqual(
    screen
  )
}

/** For looking at: test-results/screens/phone/news-flow/<name>.png and so on. */
export async function shot(
  page: Page,
  { project }: TestInfo,
  name: string
): Promise<void> {
  await page.screenshot({
    path: `test-results/screens/${project.name}/news-flow/${name}.png`,
    fullPage: true,
  })
}

/** Where a block is on the page, in pixels. */
export async function boxOf(locator: Locator) {
  const box = await locator.boundingBox()
  if (!box) throw new Error("The block is not on the page.")
  return box
}
