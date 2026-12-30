import type { ApprovalCard } from "@ktrader/capabilities/approval"
import type { Chart } from "@ktrader/capabilities/chart"
import { expect } from "@playwright/test"
import type { Page } from "@playwright/test"

import type { TurnAsked, TurnSent } from "../lib/agent/conversation"
import { accessibilityProblems, openPractice, SCHEMES, test } from "./support"

/** The panel of the agent. The server's answers are made up here, so no model is asked. */
const MINUTE = 60_000

function chart(): Chart {
  const now = Date.now()
  const bars = Array.from({ length: 72 }, (_, index) => {
    const ts = now - (72 - index) * 5 * MINUTE
    const open = 90_000 + 400 * Math.sin(index / 9) + index * 4
    const close = open + 90 * Math.sin(index * 1.7)
    return {
      ts,
      open,
      close,
      high: Math.max(open, close) + 40,
      low: Math.min(open, close) - 40,
    }
  })
  return {
    title: "Bitcoin over 6 hours",
    note: "Five-minute bars, with the 20-bar average and RSI.",
    ts: now,
    sources: ["Bitcoin: made up for a test."],
    panes: [
      {
        unit: "dollars",
        levels: [{ value: 90_250, label: "Target" }],
        series: [
          { label: "Bitcoin", hue: "sign", style: "candles", bars },
          {
            label: "Average, 20 bars",
            hue: "main",
            style: "line",
            points: bars.map(({ ts, close }) => ({ ts, value: close - 60 })),
          },
          {
            label: "Band, top",
            hue: "line-1",
            style: "line",
            points: bars.map(({ ts, close }) => ({ ts, value: close + 200 })),
          },
        ],
      },
      {
        unit: "index",
        levels: [
          { value: 70, label: "High" },
          { value: 30, label: "Low" },
        ],
        series: [
          {
            label: "RSI, 14 bars",
            hue: "main",
            style: "line",
            points: bars.map(({ ts }, index) => ({
              ts,
              value: 50 + 22 * Math.sin(index / 6),
            })),
          },
        ],
      },
    ],
  }
}

const card = (): ApprovalCard => ({
  id: "request-1",
  title: "Start the bot",
  summary:
    "Start the bot with real money, until you stop it. It then buys and sells by itself.",
  details: [
    { label: "Money", value: "Real money, on your Kalshi account" },
    { label: "Strategy", value: "A strategy" },
    { label: "Loss in one day", value: "$25.00" },
  ],
  via: "app",
  askedTs: Date.now(),
  state: "done",
  outcome: "Started the bot with real money.",
})

/** Answers the turns with these, one after the other, and keeps what was sent. */
async function answers(page: Page, ...turns: TurnSent[][]) {
  const asked: TurnAsked[] = []
  await page.route("**/api/agent/turn", async (route) => {
    asked.push(route.request().postDataJSON() as TurnAsked)
    const sent = turns[asked.length - 1] ?? []
    await route.fulfill({
      contentType: "text/event-stream",
      body: sent.map((one) => `data: ${JSON.stringify(one)}\n\n`).join(""),
    })
  })
  return asked
}
const end = (text: string): TurnSent => ({
  type: "end",
  ok: true,
  text,
  costUsd: 0.0021,
  models: ["maker/small"],
})
const say = async (page: Page, text: string): Promise<void> => {
  await page.getByLabel("Message to the agent").fill(text)
  await page.getByRole("button", { name: "Send" }).click()
}
const openAgent = (page: Page) =>
  page.getByRole("button", { name: "Agent" }).click()

test("shows what it did, and keeps the conversation", async ({ page }) => {
  const asked = await answers(page, [
    { type: "tool", id: "1", title: "Start the bot", state: "started" },
    { type: "approval", approval: card() },
    { type: "tool", id: "1", title: "Start the bot", state: "done" },
    end("It is on."),
  ])
  await openPractice(page, "/")
  await openAgent(page)
  await say(page, "Turn on the live money trade bot")
  const done = page.getByRole("region", { name: "Start the bot" })
  await expect(done).toContainText("Started the bot with real money.")
  // Nothing waits for a click.
  await expect(done.getByRole("button")).toHaveCount(0)
  await done.getByText("Details").click()
  await expect(done).toContainText("Real money, on your Kalshi account")
  expect(asked).toHaveLength(1)
  // The conversation is still there after the page was loaded again.
  await page.reload()
  await openAgent(page)
  await expect(page.getByText("It is on.")).toBeVisible()
  await expect(done).toHaveCount(1)
})

for (const colorScheme of SCHEMES)
  test(`draws a chart that everybody can read, ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme })
    await answers(page, [
      { type: "chart", chart: chart() },
      { type: "approval", approval: card() },
      end("Bitcoin rose, and it is close to its average."),
    ])
    await openPractice(page, "/")
    await openAgent(page)
    await say(page, "Draw Bitcoin")
    const figure = page.getByRole("figure").filter({ hasText: "over 6 hours" })
    await expect(figure.locator("canvas").first()).toBeVisible()
    await expect(figure).toContainText("RSI, 14 bars")
    await figure.getByText("Show as a table").click()
    await expect(figure.getByRole("table")).toContainText("Band, top")
    await figure.getByText("Show as a table").click()
    expect(await accessibilityProblems(page)).toEqual([])
    if (process.env.E2E_PICTURES)
      await page.screenshot({
        path: `${process.env.E2E_PICTURES}/${test.info().project.name}-${colorScheme}.png`,
      })
  })
