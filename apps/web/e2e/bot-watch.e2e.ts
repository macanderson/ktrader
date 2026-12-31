/** How the signs of the watch stand on the Bot page: `components/bot/watch.tsx`. */
import { expect } from "@playwright/test"

import { ask, looksRight, openAt, panel } from "./bot.support"
import { test } from "./support"

test("shows how near each sign of the bot is to an alarm", async ({
  context,
  page,
}) => {
  await ask(context, "trading")
  const main = await openAt(page, "/bot?side=paper")
  const signs = panel(main, "Signs of a fading edge")
  await expect(signs).toContainText("1 false alarm a year")
  const rows = (table: string) =>
    signs.getByRole("table", { name: table, exact: true }).locator("tbody tr")
  await expect(rows("In the markets")).toHaveCount(4)
  await expect(rows("In this bot")).toHaveCount(6)
  await expect(rows("In this bot").first()).toContainText("Rang Dec 27, 2026")
  await expect(rows("In this bot").nth(2)).toContainText("In doubt")
  // How long a lost edge takes to show, at the pace of the strategy.
  await expect(rows("In this bot").first()).toContainText(
    /about \d+ rounds, \d+ days?/
  )
  await signs.getByRole("button", { name: "More of this bot (2)" }).click()
  await expect(rows("In this bot, the others")).toHaveCount(2)
  await looksRight(page, "bot-watch")
})
