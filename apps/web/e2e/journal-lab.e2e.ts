import { expect, test as plain } from "@playwright/test"
import type { BrowserContext, Locator, Page } from "@playwright/test"

import { accessibilityProblems, openPractice, seen, test } from "./support"

/**
 * The Journal, the Lab and the playbook card on stored records. The records are
 * made up and written by the app's own writers: see `journal-lab-samples.ts`.
 * A test asks for them by name in a cookie, which only this test server reads.
 */
const SCREENS = "test-results/screens"
type Sample = "sealed" | "behind" | "opened" | "failed"

async function ask(context: BrowserContext, sample: Sample): Promise<void> {
  const { baseURL } = test.info().project.use
  if (!baseURL) throw new Error("The tests need a base URL.")
  await context.addCookies([
    { name: "ktrader-sample", value: sample, url: baseURL },
  ])
}

/** Opens a page and waits until what was read is there in place of the placeholders. */
async function open(page: Page, path: string) {
  await page.goto(path)
  const main = seen(page.getByRole("main"))
  await expect(main.getByRole("status")).toHaveCount(0)
  return main
}

async function looksRight(page: Page, name: string): Promise<void> {
  expect(await accessibilityProblems(page)).toEqual([])
  // For looking at: test-results/screens/phone/journal-sealed.png and so on.
  await page.screenshot({
    path: `${SCREENS}/${test.info().project.name}/${name}.png`,
    fullPage: true,
  })
}

/** How a contract ended, as the last column says it. */
const RESULT = /^(UP|DOWN|YES|NO)\b/

const resultsIn = (table: Locator): Promise<string[]> =>
  table.locator("tbody tr > :last-child").allInnerTexts()

const HELD = "Held back until Dec 28, 2026."
const WHICH = "15-minute windows from Dec 6, 2026 are set aside"
const MADE_UP = "These records are made up for a test."

test.describe("Journal", () => {
  test("shows stored predictions and keeps the sealed weeks shut", async ({
    page,
    context,
    request,
  }) => {
    await ask(context, "sealed")
    // What the server sends first is the page with placeholders.
    expect(await (await request.get("/journal")).text()).toContain(
      'aria-label="Loading predictions"'
    )
    const main = await open(page, "/journal")
    await expect(main).toContainText(MADE_UP)
    await expect(main).toContainText(HELD)
    await expect(main).toContainText(WHICH)

    // The score counts the 151 contracts that are not sealed.
    const record = main.getByRole("region", { name: /Kalshi's price$/ })
    await expect(record).toContainText("151")
    // Of those, 49 are 15-minute windows, all of one day: too little for the picks.
    const picks = main.getByRole("region", { name: "How the picks turned out" })
    await expect(picks).toContainText(
      "Too little to go on: 49 contracts over 1 day."
    )
    await expect(picks).toContainText("Nobody traded this.")
    await expect(
      picks.getByRole("table", { name: "Picks by confidence" })
    ).toContainText("Not proven")
    const list = main.getByRole("table", { name: /predictions/i })
    const results = await resultsIn(list)
    expect(results.length).toBeGreaterThan(100)
    // The newest are from the sealed weeks: windows without a result, hourly contracts with theirs.
    const newest = results.slice(0, 59)
    expect(newest).toContain("Held back")
    expect(newest.some((result) => RESULT.test(result))).toBe(true)

    await expect(
      main.getByRole("heading", { name: "Who was right, by order size" })
    ).toBeVisible()
    await looksRight(page, "journal-sealed")
  })

  test("shows every result once the sealed weeks are over", async ({
    page,
    context,
  }) => {
    await ask(context, "opened")
    const main = await open(page, "/journal")
    await expect(main).toContainText(MADE_UP)
    await expect(main).not.toContainText("Held back")
    const results = await resultsIn(
      main.getByRole("table", { name: /predictions/i })
    )
    // Only what has not finished is without a result.
    expect(
      results.filter((result) => RESULT.test(result)).length
    ).toBeGreaterThan(100)
    expect(new Set(results.filter((result) => !RESULT.test(result)))).toEqual(
      new Set(["Open"])
    )
    await looksRight(page, "journal-opened")
  })

  test("lists the calls or every minute, and goes back in time", async ({
    page,
    context,
  }) => {
    await ask(context, "sealed")
    const main = await open(page, "/journal")
    const list = main.getByRole("table", { name: /predictions/i })
    const which = main.getByRole("group", { name: "Which predictions to list" })
    await expect(
      which.getByRole("button", { name: "Scored", exact: true })
    ).toHaveAttribute("aria-pressed", "true")

    await which.getByRole("button", { name: "Calls", exact: true }).click()
    await expect(page).toHaveURL(/\/journal\?show=calls$/)
    await expect(main).toContainText("Only the times ktrader said buy.")
    const calls = await list
      .locator("tbody tr > :nth-last-child(2)")
      .allInnerTexts()
    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls) expect(call).toMatch(/^(UP|DOWN|YES|NO)$/)

    await which.getByRole("button", { name: "All", exact: true }).click()
    await expect(page).toHaveURL(/\/journal\?show=all$/)
    await expect(list.getByRole("row")).toHaveCount(201)
    const first = await list.getByRole("row").nth(1).innerText()
    await main.getByRole("link", { name: "Older" }).click()
    await expect(page).toHaveURL(/\/journal\?show=all&before=/)
    await expect(list.getByRole("row").nth(1)).not.toHaveText(first)
    await main.getByRole("link", { name: "Newest" }).click()
    await expect(page).toHaveURL(/\/journal\?show=all$/)
  })

  test("says what is missing when nothing is stored", async ({ page }) => {
    const main = await open(page, "/journal")
    await expect(main).toContainText("No predictions yet")
    await expect(main).toContainText("Connect file storage")
    await expect(main).not.toContainText("Held back until")
    await expect(main).not.toContainText(MADE_UP)
    await looksRight(page, "journal-empty")
  })

  test("says which store did not answer, and what to do", async ({
    page,
    context,
  }) => {
    await ask(context, "failed")
    const main = await open(page, "/journal")
    const alert = main.getByRole("alert")
    await expect(alert).toContainText("The permanent journal did not answer")
    await expect(alert).toContainText("File storage did not answer")
    await expect(alert).toContainText("Load the page again in a minute.")
    await expect(main).toContainText("The journal could not be read just now.")
    await expect(main).not.toContainText("No predictions yet")
    await looksRight(page, "journal-failed")
  })
})

test.describe("Lab", () => {
  test("shows the learner's weights and the scores, without the sealed weeks", async ({
    page,
    context,
    request,
  }) => {
    await ask(context, "sealed")
    expect(await (await request.get("/lab")).text()).toContain(
      'aria-label="Loading"'
    )
    const main = await open(page, "/lab")
    await expect(main).toContainText(MADE_UP)
    await expect(main).toContainText(HELD)
    await expect(main).toContainText(WHICH)

    const windows = main.getByRole("region", { name: "15-minute windows" })
    await expect(windows).toContainText("As it stood on Dec 5, 2026")
    await expect(windows).toContainText("nights after that are held back")
    await expect(windows).toContainText("Minutes 12 to 13")
    const hourly = main.getByRole("region", { name: "Hourly levels" })
    await expect(hourly).toContainText("As it stood on Dec 20, 2026")
    await expect(hourly).not.toContainText("held back")
    await expect(hourly).toContainText("80% to 87% of its time")

    // The chart's numbers are there as a table for whoever cannot see it.
    await hourly.getByText("Show as a table").click()
    const nights = hourly.getByRole("table", { name: /night by night/ })
    await expect(nights.getByRole("row").last()).toContainText("Dec 20, 2026")

    const scores = main.getByRole("table", { name: /odds/i }).last()
    await expect(scores).toContainText("Kalshi")
    await looksRight(page, "lab-sealed")
  })

  test("shows every night once the sealed weeks are over", async ({
    page,
    context,
  }) => {
    await ask(context, "opened")
    const main = await open(page, "/lab")
    await expect(main).not.toContainText("Held back")
    await expect(main).not.toContainText("held back")
    for (const name of ["15-minute windows", "Hourly levels"])
      await expect(main.getByRole("region", { name })).toContainText(
        "As it stood on Jan 16, 2027, after 45 nights."
      )
    await looksRight(page, "lab-opened")
  })

  test("says what is missing when nothing is stored", async ({ page }) => {
    const main = await open(page, "/lab")
    await expect(main).toContainText("Nothing learned yet")
    await expect(main).toContainText("Connect file storage")
    await expect(main).toContainText("No results yet")
    await looksRight(page, "lab-empty")
  })

  test("says which store did not answer, and what to do", async ({
    page,
    context,
  }) => {
    await ask(context, "failed")
    const main = await open(page, "/lab")
    const alert = main.getByRole("alert")
    await expect(alert).toContainText("so the scores are missing")
    await expect(alert).toContainText("what ktrader has learned is missing")
    await looksRight(page, "lab-failed")
  })
})

test.describe("The playbook card on the Now page", () => {
  /** The card on the real page, once it has been read. Without a network the page has no prices, and says so. */
  async function openCard(page: Page): Promise<Locator> {
    await page.goto("/")
    const card = seen(page.getByRole("main")).getByRole("region", {
      name: "The playbook",
    })
    await expect(card).toBeVisible()
    await expect(card.getByRole("status")).toHaveCount(0)
    return card
  }

  test("names the rule on duty, why and since when, and holds back the paper results", async ({
    page,
    context,
  }) => {
    await ask(context, "sealed")
    const card = await openCard(page)
    await expect(card).toContainText("Learned odds is on duty")
    await expect(card).toContainText("it has the best outlook")
    await expect(card).toContainText(
      /It has been picked for every window since Dec \d+, \d+:\d\d [AP]M\./
    )
    await expect(card).toContainText(HELD)
    await expect(card.getByRole("table")).toHaveCount(0)
    await looksRight(page, "playbook-sealed")
  })

  test("shows how each rule did on paper once the sealed weeks are over", async ({
    page,
    context,
  }) => {
    await ask(context, "opened")
    const card = await openCard(page)
    await expect(card).toContainText("Learned odds is on duty")
    await expect(card).not.toContainText("Held back")
    const rules = card.getByRole("table").getByRole("row")
    await expect(rules).toHaveCount(6)
    await expect(rules.nth(1)).toContainText("Learned odds")
    await expect(rules.nth(1)).toContainText("Picked")
    await expect(rules.nth(1)).toContainText(/[\d,]+ windows so far/)
    await looksRight(page, "playbook-opened")
  })

  test("says that nobody may trade while the record is behind", async ({
    page,
    context,
  }) => {
    await ask(context, "behind")
    const card = await openCard(page)
    await expect(card).toContainText("Nobody may trade right now.")
    await expect(card).toContainText("is catching up")
    await looksRight(page, "playbook-behind")
  })

  test("says what is missing when there is no record", async ({
    page,
    request,
  }) => {
    const answer = await request.get("/api/playbook")
    expect(answer.status()).toBe(200)
    expect(answer.headers()["cache-control"]).toBe("no-store")
    expect(await answer.json()).toEqual({
      state: "no_record",
      storage: "memory",
    })

    const card = await openCard(page)
    await expect(card).toContainText("No record yet")
    await expect(card).toContainText("Connect file storage")
    await looksRight(page, "playbook-empty")
  })

  test("is not read in practice mode, which runs without the server", async ({
    page,
    context,
  }) => {
    await ask(context, "opened")
    const asked: string[] = []
    page.on("request", (request) => asked.push(new URL(request.url()).pathname))
    await openPractice(page, "/")
    const card = seen(page.getByRole("main")).getByRole("region", {
      name: "The playbook",
    })
    await expect(card).toContainText("Not part of practice mode")
    expect(asked).not.toContain("/api/playbook")
    await looksRight(page, "playbook-practice")
  })
})

// Without the check for failed requests: this one is about a request that fails.
plain(
  "the playbook card says so when it cannot be read",
  async ({ page, context, baseURL }) => {
    await context.addCookies([
      { name: "ktrader-sample", value: "failed", url: baseURL ?? "" },
    ])
    const answers: number[] = []
    page.on("response", (response) => {
      if (new URL(response.url()).pathname === "/api/playbook")
        answers.push(response.status())
    })
    await page.goto("/")
    const card = seen(page.getByRole("main")).getByRole("region", {
      name: "The playbook",
    })
    await expect(card).toContainText("The playbook could not be read")
    await expect(card).toContainText("It is tried again every minute.")
    expect(answers).toEqual([503])
    expect(await accessibilityProblems(page)).toEqual([])
  }
)
