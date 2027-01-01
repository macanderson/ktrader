import { expect } from "@playwright/test"
import type { Page } from "@playwright/test"

import {
  accessibilityProblems,
  expectLive,
  openPractice,
  SCHEMES,
  seen,
  test,
  watched,
} from "./support"

/** The settings, on the made-up market. This server has no database, so every choice stays in the browser. */
const PAGES = [
  { name: "Alerts", path: "/settings/alerts" },
  { name: "Profile", path: "/settings/profile" },
  { name: "Agent", path: "/settings/agent" },
  { name: "Appearance", path: "/settings/appearance" },
] as const

async function openPage(page: Page, path: string): Promise<void> {
  await page.goto(`${path}?practice`)
  await expect(page.getByText("Loading settings")).toHaveCount(0)
}

/** On a phone the list of settings is behind a button. */
async function openList(page: Page): Promise<void> {
  const button = page.getByRole("button", { name: "All settings" })
  if (await button.isVisible()) await button.click()
}

test("the account menu leads to the settings, a screen without the app around it", async ({
  page,
}) => {
  await openPractice(page, "/")
  const menu = seen(
    page.getByRole("button", { name: "Mac Anderson, account menu" })
  )
  await menu.click()
  await page.getByRole("menuitem", { name: "Settings" }).click()
  await page.waitForURL("**/settings/alerts")
  await expect(
    seen(page.getByRole("heading", { name: "Alerts", level: 1 }))
  ).toBeVisible()
  await expect(
    seen(page.getByRole("navigation", { name: "Pages" }))
  ).toHaveCount(0)
  await expect(seen(page.getByRole("banner"))).toHaveCount(0)

  // Every page is in the list, and the list closes behind the choice on a phone.
  for (const { name, path } of PAGES) {
    await openList(page)
    await page
      .getByRole("navigation", { name: "Settings" })
      .getByRole("link", { name })
      .click()
    await page.waitForURL(`**${path}`)
    await expect(
      seen(page.getByRole("heading", { name, level: 1 }))
    ).toBeVisible()
    await expect(page.getByRole("dialog")).toHaveCount(0)
  }

  await seen(page.getByRole("link", { name: "Back to ktrader" }))
    .first()
    .click()
  await page.waitForURL(/\/$/)
  await expectLive(page)
})

test("alerts are switched on for this browser and stay on", async ({
  page,
}) => {
  await openPage(page, "/settings/alerts")
  const sound = page.getByRole("switch", { name: "Sound" })
  await expect(sound).not.toBeChecked()
  await sound.click()
  await expect(sound).toBeChecked()
  await expect(
    page
      .getByRole("region", { name: "Ways to alert you" })
      .getByText("These settings stay in this browser.")
  ).toBeVisible()
  await page.reload()
  await expect(sound).toBeChecked()
})

test("on a page with settings of both kinds each group says where its own are kept", async ({
  page,
}) => {
  await openPage(page, "/settings/alerts")
  const alarms = page.getByRole("region", { name: "When an edge fades" })
  await expect(alarms.getByRole("status")).toContainText("your account")
  await expect(alarms).not.toContainText("stay in this browser")
  await expect(
    page.getByRole("region", { name: "Ways to alert you" }).getByRole("status")
  ).toHaveCount(0)
})

test("without a database the page says that the choices stay in the browser", async ({
  page,
}) => {
  // Outside practice mode the prices are real. Without a worker nobody asks for them.
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, "Worker")
  })
  await page.goto("/settings/alerts")
  await expect(
    page.getByText(
      "No database is connected, so these settings stay in this browser."
    )
  ).toBeVisible()
})

// Not the shared `test`: the answer may well be a 404, and that is no fault of the page.
watched("an address that is no setting says so", async ({ page }) => {
  await page.goto("/settings/nothing-here?practice")
  await expect(page.getByText("There is no page here")).toBeVisible()
})

for (const scheme of SCHEMES)
  test(`every settings page is accessible and fits the screen, ${scheme}`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme: scheme })
    for (const { name, path } of PAGES) {
      await openPage(page, path)
      await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible()
      expect(await accessibilityProblems(page), name).toEqual([])
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth
        ),
        name
      ).toBe(true)
      await page.screenshot({
        path: `test-results/screens/settings-${name.toLowerCase().replace(" ", "-")}-${info.project.name}-${scheme}.png`,
      })
    }
  })
