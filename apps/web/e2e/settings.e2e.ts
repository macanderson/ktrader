import { expect, test as plain } from "@playwright/test"
import type { Page } from "@playwright/test"

import {
  accessibilityProblems,
  expectLive,
  openPractice,
  SCHEMES,
  seen,
  test,
} from "./support"

/** The settings, on the made-up market. This server has no database, so every choice stays in the browser. */
const PAGES = [
  { name: "Position size", path: "/settings/position-size" },
  { name: "Alerts", path: "/settings/alerts" },
  { name: "Profile", path: "/settings/profile" },
  { name: "Agent", path: "/settings/agent" },
  { name: "Appearance", path: "/settings/appearance" },
] as const

const bankroll = (page: Page) => page.getByLabel("Bankroll", { exact: true })
const share = (page: Page) =>
  page.getByLabel("Share of the Kelly stake", { exact: true })
const largest = (page: Page) =>
  page.getByLabel("Largest trade", { exact: true })
const atRisk = (page: Page) => page.locator("output")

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
  await page.waitForURL("**/settings/position-size")
  await expect(
    seen(page.getByRole("heading", { name: "Position size", level: 1 }))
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

test("a bankroll and a size count at once and are still there after a reload", async ({
  page,
}) => {
  await openPage(page, "/settings/position-size")
  await expect(bankroll(page)).toHaveValue("100")
  await expect(atRisk(page)).toHaveText("$50.00")

  await bankroll(page).fill("$2,500")
  await bankroll(page).press("Enter")
  await expect(bankroll(page)).toHaveValue("2,500")
  await expect(atRisk(page)).toHaveText("$1,250.00")
  await share(page).fill("100")
  await share(page).press("Enter")
  await expect(atRisk(page)).toHaveText("$2,500.00")
  await largest(page).fill("75")
  await largest(page).press("Enter")
  await expect(atRisk(page)).toHaveText("$75.00")

  await page.reload()
  await expect(bankroll(page)).toHaveValue("2,500")
  await expect(share(page)).toHaveValue("100")
  await expect(largest(page)).toHaveValue("75")
  await expect(atRisk(page)).toHaveText("$75.00")
})

test("an amount that makes no sense is explained and changes nothing", async ({
  page,
}) => {
  await openPage(page, "/settings/position-size")
  for (const [typed, words] of [
    ["0.5", "Enter at least $1."],
    ["lots", "Enter an amount such as 1,000 or 250.50."],
    ["", "Enter an amount in dollars."],
  ] as const) {
    await bankroll(page).fill(typed)
    await bankroll(page).blur()
    await expect(bankroll(page)).toHaveAccessibleDescription(words)
    await expect(bankroll(page)).toHaveAttribute("aria-invalid", "true")
    await expect(atRisk(page)).toHaveText("$50.00")
  }
  await bankroll(page).press("Escape")
  await expect(bankroll(page)).toHaveValue("100")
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

// The browser's speaker and its notifications are stood in for: what a person hears and sees is theirs to check.
test("an alert can be tried: a sound plays and a notification is shown", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const tried = { tones: 0, shown: [] as string[] }
    class StandIn {
      static permission = "granted"
      static requestPermission = () => Promise.resolve("granted")
      constructor(title: string) {
        tried.shown.push(title)
      }
    }
    const start = OscillatorNode.prototype.start
    OscillatorNode.prototype.start = function (when) {
      tried.tones += 1
      start.call(this, when)
    }
    Object.assign(window, { Notification: StandIn, tried })
  })
  await openPage(page, "/settings/alerts")
  const tried = () =>
    page.evaluate(
      () =>
        (window as unknown as { tried: { tones: number; shown: string[] } })
          .tried
    )
  const show = page.getByRole("button", { name: "Show a notification" })
  await expect(show).toBeDisabled()

  await page.getByRole("button", { name: "Play a sound" }).click()
  await expect.poll(async () => (await tried()).tones).toBe(2)

  // Turning the switch on shows a notification of its own, so only one more counts for the button.
  await page.getByRole("switch", { name: "Browser notifications" }).click()
  await expect.poll(async () => (await tried()).shown.length).toBe(1)
  await show.click()
  await expect.poll(async () => (await tried()).shown.length).toBe(2)
  await expect(
    page.getByText("Sent. If you do not see it", { exact: false })
  ).toBeVisible()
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
  await page.goto("/settings/position-size")
  await expect(
    page.getByText(
      "No database is connected, so these settings stay in this browser."
    )
  ).toBeVisible()
})

// The plain test: the answer may well be a 404, and that is no fault of the page.
plain("an address that is no setting says so", async ({ page }) => {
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
