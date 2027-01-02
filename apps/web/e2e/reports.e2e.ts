import { expect } from "@playwright/test"
import type { BrowserContext, Locator, Page } from "@playwright/test"

import { accessibilityProblems, seen, test } from "./support"

/**
 * The Reports page on a made-up ledger of the account: see `reports-samples.ts`.
 * A test asks for it by name in a cookie, which only this test server reads.
 */
async function ask(
  context: BrowserContext,
  sample: "reports-account" | "reports-empty"
): Promise<void> {
  const { baseURL } = test.info().project.use
  if (!baseURL) throw new Error("The tests need a base URL.")
  await context.addCookies([
    { name: "ktrader-sample", value: sample, url: baseURL },
  ])
}

/** Opens the page and waits for the statement. */
async function open(page: Page): Promise<Locator> {
  await page.goto("/reports")
  const main = seen(page.getByRole("main"))
  await expect(main.getByText(/Read from Kalshi at /)).toBeVisible()
  return main
}

const BY_HAND = "Trades placed by hand"
const BALANCES = "Balances, deposits and withdrawals"
const DAY = String.raw`\d{4}-\d\d-\d\d`

test.describe("Reports", () => {
  test("begins with profit alone, without the trades placed by hand", async ({
    page,
    context,
  }) => {
    await ask(context, "reports-account")
    const main = await open(page)
    await expect(main.getByRole("switch", { name: BY_HAND })).not.toBeChecked()
    await expect(main.getByRole("switch", { name: BALANCES })).not.toBeChecked()
    await expect(main.getByText(/^\d+ left out$/)).toBeVisible()
    // Seven numbers to watch, each held against the 30 days before.
    await expect(main.getByText("Profit per trade")).toBeVisible()
    await expect(main.getByText(/the 30 days before/)).toHaveCount(7)
    // No amount of cash anywhere: no panel, no list, no balance.
    await expect(main.getByRole("heading", { name: "Cash" })).toHaveCount(0)
    await expect(main.getByText(/^Cash \(/)).toHaveCount(0)
    await expect(
      main.getByText(/Balance at|^Deposits$|^Withdrawals$| after$/)
    ).toHaveCount(0)
    await expect(
      main.getByRole("link", { name: "Download PDF" })
    ).toHaveAttribute(
      "href",
      new RegExp(
        String.raw`^/api/reports/statement/pdf\?from=${DAY}&to=${DAY}$`
      )
    )
    expect(await accessibilityProblems(page)).toEqual([])
  })

  test("opens with the chosen time frame in view", async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await ask(context, "reports-account")
    const main = await open(page)
    await expect(
      main
        .getByRole("group", { name: "Time frame" })
        .getByRole("button", { name: "30 days" })
    ).toBeInViewport({ ratio: 1 })
  })

  test("shows the cash and the trades by hand when asked, and the PDF follows", async ({
    page,
    context,
  }) => {
    await ask(context, "reports-account")
    const main = await open(page)
    await main.getByRole("switch", { name: BY_HAND }).click()
    await main.getByRole("switch", { name: BALANCES }).click()
    await expect(main.getByRole("heading", { name: "Cash" })).toBeVisible()
    await expect(main.getByText("Balance at the end")).toBeVisible()
    await expect(main.getByText(/left out$/)).toHaveCount(0)

    await main.getByRole("button", { name: /^Cash \(\d+\)$/ }).click()
    const lines = main.getByRole("table", {
      name: "Every line that moved cash, newest first",
    })
    await expect(
      lines.getByRole("columnheader", { name: "Balance" })
    ).toBeVisible()
    await main.getByRole("button", { name: /^Confirmations \(\d+\)$/ }).click()
    await expect(main.getByText("By hand").first()).toBeVisible()
    expect(await accessibilityProblems(page)).toEqual([])

    const link = main.getByRole("link", { name: "Download PDF" })
    await expect(link).toHaveAttribute("href", /&manual=1&balances=1$/)
    const pdf = await page.request.get((await link.getAttribute("href")) ?? "")
    expect(pdf.headers()["content-type"]).toBe("application/pdf")
    expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-")
  })

  test("takes any time frame, also two days of one's own", async ({
    page,
    context,
  }) => {
    await ask(context, "reports-account")
    const main = await open(page)
    await main.getByRole("button", { name: "All time" }).click()
    // The whole account has no period before it.
    await expect(main.getByText("Since the first trade")).toHaveCount(7)

    await main.getByRole("button", { name: "Custom" }).click()
    // The seven days up to today, typed by hand.
    const last = await main.getByLabel("Last day").inputValue()
    const first = new Date(Date.parse(`${last}T00:00:00Z`) - 6 * 86_400_000)
      .toISOString()
      .slice(0, 10)
    await main.getByLabel("First day").fill(first)
    await expect(main.getByText(/the 7 days before/)).toHaveCount(7)
    await expect(
      main.getByRole("link", { name: "Download PDF" })
    ).toHaveAttribute("href", new RegExp(`from=${first}&to=${last}$`))
  })

  test("shows the bots on paper by themselves, and keeps the statement", async ({
    page,
    context,
  }) => {
    await ask(context, "reports-account")
    const main = await open(page)
    await main.getByRole("button", { name: "Paper", exact: true }).click()
    await expect(
      main.getByText("Paper account, simulated trades")
    ).toBeVisible()
    await expect(main.getByText(/Read from ktrader's record at /)).toBeVisible()
    // An account of play money holds no trade by hand.
    await expect(main.getByRole("switch", { name: BY_HAND })).toHaveCount(0)
    await main.getByRole("switch", { name: BALANCES }).click()
    await expect(main.getByText("Play money put in")).toBeVisible()
    await main.getByRole("button", { name: "By hour" }).click()
    await expect(
      main.getByRole("table", { name: "Profit by hour" })
    ).toBeVisible()
    await main.getByRole("button", { name: /^Payments \(\d+\)$/ }).click()
    expect(await accessibilityProblems(page)).toEqual([])

    const link = main.getByRole("link", { name: "Cash as CSV" })
    await expect(link).toHaveAttribute("href", /money=paper.*&list=cash$/)
    const csv = await page.request.get((await link.getAttribute("href")) ?? "")
    expect(csv.headers()["content-type"]).toContain("text/csv")
    expect(await csv.text()).toContain("Paper account, simulated trades")

    await main.getByRole("button", { name: "Save to library" }).click()
    await expect(
      main.getByRole("link", { name: "Open it in the library" })
    ).toHaveAttribute("href", /^\/library\/[0-9a-f-]+$/)
  })

  test("says so when the account has no trade", async ({ page, context }) => {
    await ask(context, "reports-empty")
    const main = await open(page)
    await expect(main.getByText("No trade in this time frame")).toBeVisible()
    await expect(main.getByText("No trade with a result")).toHaveCount(3)
    expect(await accessibilityProblems(page)).toEqual([])
  })
})
