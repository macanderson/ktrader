import { expect } from "@playwright/test"
import type { Page } from "@playwright/test"

import { accessibilityProblems, seen, test } from "./support"

/**
 * The icon that holds an explanation (`Explain` in packages/ui/src/kit/explain.tsx). Its words
 * are in no page until it opens, so only a browser can show that everybody gets to them. The
 * Lab has both kinds: a small panel for a few sentences, and a window for a long one.
 */
const SHORT = { about: "Lab", says: "How ktrader makes up its mind" }
const LONG = { about: "From a price to a call", says: "Kalshi" }

const icon = (page: Page, about: string) =>
  seen(page.getByRole("main")).getByRole("button", {
    name: `About ${about}`,
    exact: true,
  })
const opened = (page: Page, about: string) =>
  page.getByRole("dialog", { name: about, exact: true })

test.beforeEach(async ({ page }) => {
  await page.goto("/lab")
  await expect(icon(page, SHORT.about)).toBeVisible()
  await expect(opened(page, SHORT.about)).toHaveCount(0)
})

test("a press opens a short explanation, and one beside it closes it", async ({
  page,
}) => {
  await icon(page, SHORT.about).click()
  const panel = opened(page, SHORT.about)
  await expect(panel).toBeVisible()
  await expect(panel).toContainText(SHORT.says)
  // The panel fits the screen, also from an icon at its edge.
  await expect(panel).toBeInViewport({ ratio: 1 })
  expect(await accessibilityProblems(page)).toEqual([])
  await page.mouse.click(5, 600)
  await expect(panel).toHaveCount(0)
})

test("the keyboard opens and closes it, and comes back to the icon", async ({
  page,
}) => {
  const button = icon(page, SHORT.about)
  await button.focus()
  await page.keyboard.press("Enter")
  await expect(opened(page, SHORT.about)).toContainText(SHORT.says)
  await page.keyboard.press("Escape")
  await expect(opened(page, SHORT.about)).toHaveCount(0)
  await expect(button).toBeFocused()
})

test("a pointer that rests on it opens it without a press", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "A finger does not rest on a page.")
  // The icon is there before the page answers to a pointer. A pointer that came too early comes again.
  await expect(async () => {
    await page.mouse.move(5, 600)
    await icon(page, SHORT.about).hover()
    await expect(opened(page, SHORT.about)).toBeVisible({ timeout: 1_000 })
  }).toPass({ timeout: 15_000 })
  await expect(opened(page, SHORT.about)).toContainText(SHORT.says)
  await page.mouse.move(5, 600)
  await expect(opened(page, SHORT.about)).toHaveCount(0)
})

test("a long explanation opens in a window with its name on it", async ({
  page,
}) => {
  await icon(page, LONG.about).click()
  const window = opened(page, LONG.about)
  await expect(window.getByRole("heading", { name: LONG.about })).toBeVisible()
  await expect(window).toContainText(LONG.says)
  expect(await accessibilityProblems(page)).toEqual([])
  await window.getByRole("button", { name: "Close" }).click()
  await expect(window).toHaveCount(0)
  await expect(icon(page, LONG.about)).toBeFocused()
})

test("a finger has 44 pixels to press", async ({ page, isMobile }) => {
  test.skip(!isMobile, "A mouse is exact.")
  // The room around the icon belongs to it. It takes none on the page.
  const area = await icon(page, SHORT.about).evaluate((button) => {
    const box = getComputedStyle(button, "::after")
    return [parseFloat(box.width), parseFloat(box.height)]
  })
  for (const side of area) expect(side).toBeGreaterThanOrEqual(44)
})
