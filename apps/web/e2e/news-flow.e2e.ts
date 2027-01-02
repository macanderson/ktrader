/**
 * News, and the history part of Flow, at a phone and a desktop size.
 *
 * The server these tests start has no file storage and no database, so the
 * real pages are tested for what they say then. What the filled pages look
 * like is tested in the gallery (/kit), which is made for made-up samples and
 * does not exist on the production site. The way from storage to the page is
 * tested without a browser, against the stand-ins for storage:
 * app/news/load.test.ts and app/flow/history.test.ts.
 */
import { expect } from "@playwright/test"

import {
  boxOf,
  expectNoSidewaysScroll,
  main,
  openSample,
  panel,
  shot,
} from "./news-flow.support"
import {
  accessibilityProblems,
  explained,
  openPractice,
  SCHEMES,
  test,
} from "./support"

test.describe("News with nothing connected", () => {
  test("says what is missing and what to do", async ({ page }, info) => {
    // Practice mode: a test never asks an exchange for prices.
    await openPractice(page, "/news")
    await expect(
      main(page).getByRole("heading", { level: 1, name: "News" })
    ).toBeVisible()
    await expect(main(page).getByRole("status")).toHaveCount(0)
    await expect(main(page)).toContainText("No news yet")
    await expect(main(page)).toContainText(
      "Headlines and scheduled releases are kept in file storage, and this server has none. Set DOCUMENTS_BUCKET on the server and restart it."
    )
    // The list of what to set names the settings, never a value.
    await expect(main(page)).toContainText("BLOB_STORE_ID")
    await expect(main(page)).toContainText("CRON_SECRET")
    await expectNoSidewaysScroll(page)
    expect(await accessibilityProblems(page)).toEqual([])
    await shot(page, info, "news-nothing-connected")
  })

  test("arrives with a placeholder, before any script has run", async ({
    request,
  }) => {
    const html = await (await request.get("/news")).text()
    expect(html).toContain('aria-label="Loading news"')
  })
})

test.describe("News with stored headlines and releases", () => {
  test("shows the time to the next release and the windows it falls into", async ({
    page,
  }, info) => {
    await openSample(page, "news")
    const calendar = panel(page, "Scheduled")
    const releases = calendar.getByRole("listitem")
    await expect(releases).toHaveCount(3)

    // The sample's clock stands at 2:23:18 PM. The press conference is at 2:30.
    const next = releases.nth(0)
    await expect(next).toContainText("Fed press conference")
    await expect(next).toContainText("Next release in")
    await expect(next.getByRole("timer")).toContainText("06:42")
    await expect(next).toContainText("Quiet 2:28 PM to 2:40 PM")
    await expect(next).toContainText(
      "Falls into 2 windows, 2:15 – 2:45 PM, and the 3 PM levels and ranges."
    )
    // Only one release is the next one.
    await expect(calendar.getByText("Next release in")).toHaveCount(1)

    await expect(releases.nth(1)).toContainText("Consumer prices")
    await expect(releases.nth(1)).toContainText(
      "Falls into 2 windows, 8:15 – 8:45 AM, and the 9 AM levels and ranges."
    )
    // A release on the hour is in the hour that ends there and in the one that starts.
    await expect(releases.nth(2)).toContainText("Weekly options expire")
    await expect(releases.nth(2)).toContainText(
      "Falls into 2 windows, 2:45 – 3:15 AM, and the 3 AM and 4 AM levels and ranges."
    )
    // Within a day every release counts down. Further off, only the next one says how long.
    await expect(releases.nth(1).getByRole("timer")).toContainText("18:06:42")
    await expect(releases.nth(2).getByRole("timer")).toHaveCount(0)

    await expect(panel(page, "Headlines").getByRole("listitem")).toHaveCount(3)
    await expect(panel(page, "Sources")).toContainText("Federal Reserve")
    await expectNoSidewaysScroll(page)
    await shot(page, info, "news-filled")
  })

  test("says so while the quiet time around a release is on", async ({
    page,
  }, info) => {
    // The same page half a minute before the press conference, at 2:29:28 PM.
    await openSample(page, "news-quiet")
    const next = panel(page, "Scheduled").getByRole("listitem").first()
    await expect(next).toContainText("Fed press conference")
    await expect(next).toContainText("Next release in")
    await expect(next.getByRole("timer")).toContainText("00:32")
    await expect(next).toContainText("Quiet now, until 2:40 PM")
    await expect(next).not.toContainText("Quiet 2:28 PM to")
    // The others are quiet later.
    await expect(panel(page, "Scheduled").getByText("Quiet now")).toHaveCount(1)
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme })
      await expect(page.locator("html")).toHaveClass(new RegExp(scheme))
      expect(await accessibilityProblems(page)).toEqual([])
    }
    await shot(page, info, "news-quiet")
  })

  for (const scheme of SCHEMES)
    test(`passes the accessibility checks in ${scheme}`, async ({
      page,
    }, info) => {
      await page.emulateMedia({ colorScheme: scheme })
      await openSample(page, "news")
      await expect(page.locator("html")).toHaveClass(new RegExp(scheme))
      expect(await accessibilityProblems(page)).toEqual([])
      await shot(page, info, `news-filled-${scheme}`)
    })
})

test.describe("Flow with no database", () => {
  test("shows live trades, and says why there is no history and what to do", async ({
    page,
  }, info) => {
    await openPractice(page, "/flow")
    await expect(main(page)).toContainText("Orders a second")
    const history = panel(page, "By order size")
    await expect(history).toContainText("History is switched off")
    await expect(history).toContainText(
      "Finished markets are kept in the permanent journal, and this deployment has no database. Connect a Postgres database, then deploy again."
    )
    // One list of what to set, under the history.
    await expect(main(page).getByRole("region", { name: "Setup" })).toHaveCount(
      1
    )
    await expect(main(page)).toContainText("DATABASE_URL")
    await expectNoSidewaysScroll(page)
    expect(await accessibilityProblems(page)).toEqual([])
    await shot(page, info, "flow-no-database")
  })

  test("sends the history's placeholder first, so that live trades never wait for it", async ({
    request,
  }) => {
    const html = await (await request.get("/flow")).text()
    expect(html).toContain('aria-label="Loading trades"')
    expect(html).toContain('aria-label="Loading history"')
  })

  test("still says so when live prices are not connected either", async ({
    page,
  }, info) => {
    await page.addInitScript(() => {
      Reflect.deleteProperty(window, "Worker")
    })
    await page.goto("/flow")
    await expect(main(page)).toContainText(
      "Live prices cannot run in this browser"
    )
    await expect(main(page)).not.toContainText("No trades yet")
    await expect(panel(page, "By order size")).toContainText(
      "History is switched off"
    )
    // Still one list, now with live prices in it.
    const setup = main(page).getByRole("region", { name: "Setup" })
    await expect(setup).toHaveCount(1)
    await expect(setup).toContainText("Three things are switched off")
    await expect(setup).toContainText("DATABASE_URL")
    expect(await accessibilityProblems(page)).toEqual([])
    await shot(page, info, "flow-nothing-connected")
  })
})

test.describe("Flow with a history", () => {
  test("shows what each order size did, next to the live list", async ({
    page,
    isMobile,
  }, info) => {
    await openSample(page, "flow")
    const live = panel(page, "Orders")
    const sizes = panel(page, "By order size")
    const days = panel(page, "Day by day")
    const past = panel(page, "Past big orders")

    // One row for each size class, largest first.
    const rows = sizes.getByRole("row")
    await expect(rows).toHaveCount(5)
    for (const [i, name] of ["Mega", "Whale", "Mid", "Retail"].entries())
      await expect(rows.nth(i + 1)).toContainText(name)
    await expect(sizes).toContainText("Since Nov 10")
    expect(await explained(sizes, "By order size")).toContain(
      "What each order size did in finished markets."
    )

    // Up and down are never colour alone: every amount made or lost has a sign.
    for (const made of await sizes.locator("tbody td:last-child").all())
      await expect(made).toHaveText(/^[+−-]\$|^\$0/)

    // Nothing is held back any more, so no page may say so.
    await expect(main(page)).not.toContainText("Left out until")

    const liveBox = await boxOf(live)
    const sizesBox = await boxOf(sizes)
    if (isMobile) {
      // One column: the window, the live list, then the history.
      expect(sizesBox.y).toBeGreaterThanOrEqual(liveBox.y + liveBox.height)
    } else {
      // Two columns: the history on the left, the live list beside it.
      expect(liveBox.x).toBeGreaterThanOrEqual(sizesBox.x + sizesBox.width)
      expect(liveBox.y).toBeLessThan(sizesBox.y)
      expect(liveBox.y + liveBox.height).toBeGreaterThan(sizesBox.y)
    }
    await expectNoSidewaysScroll(page)
    await shot(page, info, "flow-filled")

    // A week of days shows. The rest opens on request.
    await expect(days.locator("tbody tr")).toHaveCount(7)
    await days.getByRole("button", { name: "Show all 30 days" }).click()
    await expect(days.locator("tbody tr")).toHaveCount(30)
    await expect(days.getByRole("button", { name: /Show all/ })).toHaveCount(0)

    // Another size class has other numbers on the same days.
    const megaDay = await days.locator("tbody tr").first().innerText()
    await days.getByRole("button", { name: "Retail" }).click()
    await expect(days.locator("tbody tr")).toHaveCount(30)
    await expect(days.locator("tbody tr").first()).not.toHaveText(megaDay, {
      useInnerText: true,
    })

    // Past big orders can be narrowed to one size class.
    await expect(past.locator("tbody tr")).toHaveCount(12)
    await past.getByRole("button", { name: "Mega" }).click()
    const megas = past.locator("tbody tr")
    await expect(megas.first()).toContainText("Mega")
    for (const row of await megas.all())
      await expect(row).not.toContainText("Whale")
    await expectNoSidewaysScroll(page)
    await shot(page, info, "flow-filled-opened")
  })

  for (const scheme of SCHEMES)
    test(`passes the accessibility checks in ${scheme}`, async ({
      page,
    }, info) => {
      await page.emulateMedia({ colorScheme: scheme })
      await openSample(page, "flow")
      await expect(page.locator("html")).toHaveClass(new RegExp(scheme))
      expect(await accessibilityProblems(page)).toEqual([])
      await shot(page, info, `flow-filled-${scheme}`)
    })
})

test.describe("Flow while the trades are not known", () => {
  test("says that they are not known, and never that nobody traded", async ({
    page,
  }, info) => {
    await openSample(page, "flow-unknown")
    const window = panel(page, /window$/)
    const live = panel(page, "Orders")
    for (const block of [window, live]) {
      await expect(block).toContainText("Trades are not known right now")
      await expect(block).toContainText(
        "ktrader has heard nothing about this window's trades for a while. People may have traded since."
      )
    }
    // Not with either choice of the list.
    await live.getByRole("button", { name: "All" }).click()
    await expect(live).toContainText("Trades are not known right now")
    for (const wrong of [
      "No trades yet",
      "None so far",
      "No big orders",
      "No finished orders",
    ])
      await expect(main(page)).not.toContainText(wrong)
    // No number stands in for what is not known.
    await expect(window).not.toContainText("$")
    await expect(main(page)).not.toContainText("Orders a second")

    // The database is a separate matter, and says so by itself.
    await expect(panel(page, "By order size")).toContainText(
      "History could not be read"
    )
    await expect(panel(page, "By order size")).toContainText(
      "The database did not answer. Reload this page in a moment. Live trades do not depend on it."
    )
    await expectNoSidewaysScroll(page)
    expect(await accessibilityProblems(page)).toEqual([])
    await shot(page, info, "flow-trades-not-known")
  })
})
