import { STRATEGIES } from "@ktrader/core/strategy/catalog"
import { expect } from "@playwright/test"
import type { Locator, Page } from "@playwright/test"

import { expectNoSidewaysScroll } from "./news-flow.support"
import { accessibilityProblems, SCHEMES, seen, test } from "./support"

/**
 * The tabs of the Lab. The experiments are the stand-in data of `lib/lab/experiments/practice.ts`,
 * and the strategies are those of the catalog. The odds are in `journal-lab.e2e.ts`.
 */
async function settled(page: Page): Promise<Locator> {
  const main = seen(page.getByRole("main"))
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("Lab")
  await expect(main.getByRole("status")).toHaveCount(0)
  return main
}

async function open(page: Page, path: string): Promise<Locator> {
  await page.goto(path)
  return settled(page)
}

async function looksRight(page: Page, name: string): Promise<void> {
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: `test-results/screens/${test.info().project.name}/${name}.png`,
    fullPage: true,
  })
}

const tab = (page: Page, name: string): Locator =>
  seen(page.getByRole("navigation", { name: "Lab" })).getByRole("link", {
    name,
    exact: true,
  })

test("the first page has the results, and every line leads to its experiment", async ({
  page,
}) => {
  const main = await open(page, "/lab?practice")
  await expect(main).toContainText("These records are made up for a test.")
  await expect(tab(page, "Results")).toHaveAttribute("aria-current", "page")
  await expect(main.getByRole("heading", { level: 2 })).toHaveText([
    "Held up and not used yet",
    "Running and waiting",
    "Newest results",
    "By subject",
  ])
  const unused = main.getByRole("region", { name: "Held up and not used yet" })
  await expect(unused.getByRole("article").getByRole("heading")).toHaveText([
    "Two sample signals at once",
    "The sample rule at weekends",
  ])
  await expect(unused).toContainText("4.0% of the time, after 3 versions")
  await expect(unused).toContainText("from the old record")
  await expect(unused).toContainText("measured by the lab")
  await expect(unused).toContainText("2 results")
  await expect(unused).toContainText(
    "It earned 1.2 cents a contract on made-up books."
  )
  await expect(
    main.getByRole("region", { name: "Running and waiting" })
  ).toContainText("Next step on Jan 5, 2027 or later")
  // How the order comes about stands behind the icon.
  await unused
    .getByRole("button", { name: "About Held up and not used yet" })
    .click()
  const words = page.getByRole("dialog")
  await expect(words).toContainText("The strongest evidence comes first")
  await expect(words).toContainText(
    "nothing is written down as having come of them"
  )
  await page.keyboard.press("Escape")
  await expect(words).toHaveCount(0)

  await unused.getByRole("link", { name: "Two sample signals at once" }).click()
  await expect(page).toHaveURL(
    /\/lab\/experiments\/sample-two-signals\?practice=$/
  )
  const one = await settled(page)
  await expect(
    seen(one.getByText("The verdict rests on this reading."))
  ).toHaveCount(1)
  await expect(
    seen(one.getByText("Not measured by the lab, so it proves nothing."))
  ).toHaveCount(1)
  await expect(
    seen(one.getByText("At least 0.5 cents", { exact: true }))
  ).toHaveCount(2)
})

test("the icon of a heading stays beside its last word when the heading wraps", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 812 })
  const main = await open(page, "/lab?show=unused&practice")
  const heading = main.getByRole("heading", { level: 2 })
  await expect(heading).toHaveText(["Held up and not used yet"])
  const icon = await main
    .getByRole("button", { name: "About Held up and not used yet" })
    .elementHandle()
  // Both at one moment: what loads above them still moves the page.
  const at = await heading.evaluate((element, button) => {
    const words = document.createRange()
    words.selectNodeContents(element)
    // A heading that wraps has one box for each line.
    const lines = [...words.getClientRects()]
    const last = lines.at(-1)
    const beside = button?.getBoundingClientRect()
    if (!last || !beside) throw new Error("The heading or its icon is gone.")
    return {
      lines: lines.length,
      gap: beside.left - last.right,
      isOnLastLine: beside.top < last.bottom && beside.bottom > last.top,
    }
  }, icon)
  expect(at.lines).toBeGreaterThan(1)
  expect(at.gap).toBeGreaterThanOrEqual(0)
  expect(at.gap).toBeLessThan(8)
  expect(at.isOnLastLine).toBe(true)
  await expectNoSidewaysScroll(page)
  await main.getByRole("link", { name: "Every group" }).click()
  await expect(page).toHaveURL(/\/lab\?practice=$/)
})

/** CI keeps these pictures of every run: see "What the Lab looks like" in `.github/workflows/ci.yml`. */
for (const scheme of SCHEMES)
  test(`the results, the experiments and one experiment can be read in ${scheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme })
    for (const [name, path] of [
      ["results", "/lab?practice"],
      ["unused", "/lab?show=unused&practice"],
      ["bench", "/lab/bench?practice"],
      ["gaps", "/lab/gaps?practice"],
      ["experiments", "/lab/experiments?practice"],
      ["experiment", "/lab/experiments/sample-two-signals?practice"],
      ["search", "/lab/search?practice"],
    ] as const) {
      await open(page, path)
      await looksRight(page, `lab-${name}-${scheme}`)
    }
  })

test("the experiments are listed newest first, filtered and opened", async ({
  page,
}) => {
  const main = await open(page, "/lab/experiments?practice")
  await expect(tab(page, "Experiments")).toHaveAttribute("aria-current", "page")
  await expect(main).toContainText("9 experiments on 3 subjects")
  const rows = main.getByRole("article")
  await expect(rows.getByRole("heading")).toHaveText([
    "The sample rule on new days",
    "Start the sample rule a minute later",
    "The sample rule in wide books",
    "Two sample signals at once",
    "Sell the sample rule early",
    "Slow books",
    "Round prices",
    "The sample rule at weekends",
    "Round prices, the line on 50 cents",
  ])
  for (const [index, state] of [
    "Registered",
    "Registered",
    "Running",
    "Held up",
    "Held up",
    "Unclear",
    "Did not hold up",
  ].entries())
    await expect(rows.nth(index)).toContainText(state)

  const state = main.getByLabel("State")
  await state.selectOption("done")
  await expect(rows).toHaveCount(6)
  await expect(page).toHaveURL(/\/lab\/experiments\?state=done&practice=$/)
  await main.getByLabel("Text").fill("65 cents")
  await main.getByRole("button", { name: "Search", exact: true }).click()
  await expect(rows).toHaveCount(1)
  await main.getByRole("button", { name: "Clear" }).click()
  await expect(rows).toHaveCount(9)
  await state.selectOption("Refused as a repeat")
  await expect(rows).toHaveCount(1)
  await expect(main).toContainText("Asked for again once and refused")
  await state.selectOption("Held up")
  await expect(rows).toHaveCount(3)

  await main.getByRole("link", { name: "Sell the sample rule early" }).click()
  await expect(page).toHaveURL(
    /\/lab\/experiments\/sample-early-exit\?practice=$/
  )
  const one = await settled(page)
  // The list has the same texts, and stays in the document, hidden.
  await expect(
    one.getByRole("heading", { level: 2, name: "Sell the sample rule early" })
  ).toBeVisible()
  await expect(seen(one.getByText("1 in 50, after 4 versions."))).toBeVisible()
  await expect(one).toContainText("The half with quiet days did as well")
  await expect(one).toContainText("+0.4% a day, ×1.03 in a week")
  await expect(one).toContainText("Sell the sample rule at 65 cents")
  await one.getByRole("link", { name: "All experiments" }).click()
  await expect(page).toHaveURL(/\/lab\/experiments\?practice=$/)
})

test("an experiment of the old record says where it stood and leads to its study", async ({
  page,
}) => {
  const main = await open(
    page,
    "/lab/experiments/sample-old-round-prices-cents?practice"
  )
  await expect(main).toContainText(
    "From the old record: notes/sample/old.md, line 12."
  )
  await looksRight(page, "lab-old-experiment")
  await main.getByRole("link", { name: "sample-round-prices" }).click()
  await seen(
    page.getByRole("main").getByRole("link", { name: "1 line of this study" })
  ).click()
  await expect(page).toHaveURL(/study=sample-round-prices/)
  const lines = seen(page.getByRole("main"))
  await expect(lines.getByRole("article")).toHaveCount(1)
  await expect(lines).toContainText("Lines of the old record that belong to")
})

test("a filter that nothing fits says so", async ({ page }) => {
  const main = await open(
    page,
    "/lab/experiments?practice&text=nothing-like-this"
  )
  await expect(main).toContainText("No experiment fits")
})

test("the changes say who made them and what came of them", async ({
  page,
}) => {
  await open(page, "/lab?practice")
  await tab(page, "Changes").click()
  await expect(page).toHaveURL(/\/lab\/changes\?practice=$/)
  const main = await settled(page)
  await expect(main.getByRole("article")).toHaveCount(3)
  for (const words of [
    "by the shepherd",
    "Another change came first.",
    "It sold too late in 4 of 9 made-up rounds.",
    "+0.3% a day, ×1.02 in a week",
    "+0.21% a day, ×1.01 in a week, over 3.5 days and 64 trades",
    "No reason recorded.",
  ])
    await expect(main).toContainText(words)
  await expect(
    main.getByRole("link", { name: "sample-early-exit" })
  ).toHaveAttribute("href", /^\/lab\/experiments\/sample-early-exit/)
  await main.getByText("Details").click()
  await expect(main.getByText("Sample rule 2, early exit")).toBeVisible()
  await looksRight(page, "lab-changes")
})

test("the addresses of the research lead to the Lab, with their query", async ({
  page,
}) => {
  for (const [from, to] of [
    [
      "/research?state=done&practice",
      /\/lab\/experiments\?state=done&practice/,
    ],
    ["/research/changes?practice", /\/lab\/changes\?practice/],
    [
      "/research/experiments/sample-early-exit?practice",
      /\/lab\/experiments\/sample-early-exit\?practice/,
    ],
  ] as const) {
    await open(page, from)
    await expect(page).toHaveURL(to)
  }
})

test("without a database the Lab says so, and its tabs go on working", async ({
  page,
}) => {
  const main = await open(page, "/lab")
  await expect(main).toContainText("No database is connected")
  await tab(page, "Strategies").click()
  await expect(page).toHaveURL(/\/lab\/strategies$/)
  await expect((await settled(page)).getByRole("article")).toHaveCount(
    STRATEGIES.length
  )
})

test("an experiment or a strategy that does not exist has no page", async ({
  page,
}) => {
  for (const path of [
    "/lab/experiments/nobody?practice",
    "/lab/strategies/nobody",
  ]) {
    await page.goto(path)
    await expect(seen(page.getByText("There is no page here"))).toBeVisible()
  }
})

test("the strategies are those of the catalog, each with its versions", async ({
  page,
}) => {
  const main = await open(page, "/lab/strategies")
  await expect(main.getByRole("article").getByRole("heading")).toHaveText(
    STRATEGIES.map(({ name }) => name)
  )
  await looksRight(page, "lab-strategies")

  await main.getByRole("link", { name: "Learned odds", exact: true }).click()
  await expect(page).toHaveURL(/\/lab\/strategies\/learned-odds$/)
  const one = await settled(page)
  await expect(
    one.getByRole("heading", { level: 2, name: "Learned odds" })
  ).toBeVisible()
  const versions = STRATEGIES.find(({ id }) => id === "learned-odds")?.versions
  await expect(one.getByRole("link", { name: /^Tests and runs/ })).toHaveCount(
    versions?.length ?? 0
  )
  await expect(
    one.getByRole("link", { name: "Tests and runs of version 1", exact: true })
  ).toHaveAttribute("href", "/strategies/learned-odds@1")
  // Every version but the first says what is new in it.
  await expect(one.getByRole("heading", { name: /^New since/ })).toHaveCount(
    (versions?.length ?? 0) - 1
  )
  await looksRight(page, "lab-strategy")
})

test("the tabs work with the keyboard at 375 pixels, and no page is wider", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await open(page, "/lab")
  await expectNoSidewaysScroll(page)
  await tab(page, "Changes").focus()
  /** Enter opens the tab that has the focus, and the focus stays on it. */
  const enter = async (name: string, path: string): Promise<void> => {
    await expect(tab(page, name)).toBeFocused()
    await expect(tab(page, name)).toBeInViewport({ ratio: 0.99 })
    await page.keyboard.press("Enter")
    await expect(page).toHaveURL(new RegExp(`${path}$`))
    await settled(page)
    await expect(tab(page, name)).toHaveAttribute("aria-current", "page")
    await expect(tab(page, name)).toBeFocused()
    await expectNoSidewaysScroll(page)
  }
  await page.keyboard.press("Tab")
  await enter("Strategies", "/lab/strategies")
  await looksRight(page, "lab-375-strategies")
  await page.keyboard.press("Tab")
  await enter("Bench", "/lab/bench")
  await page.keyboard.press("Tab")
  await enter("Gaps", "/lab/gaps")
  await page.keyboard.press("Tab")
  await enter("Odds", "/lab/odds")
  await looksRight(page, "lab-375-odds")
  // From the last tab back to the first.
  for (let n = 0; n < 7; n++) await page.keyboard.press("Shift+Tab")
  await enter("Results", "/lab")
  await page.keyboard.press("Tab")
  await enter("Experiments", "/lab/experiments")
  for (const path of [
    "/lab?practice",
    "/lab/experiments?practice",
    "/lab/experiments/sample-two-signals?practice",
    "/lab/search?practice",
    "/lab/strategies/learned-odds",
    "/lab/bench?practice",
    "/lab/gaps?practice",
  ]) {
    await open(page, path)
    await expectNoSidewaysScroll(page)
  }
})

test("a new experiment is registered after a look at the others on its subject", async ({
  page,
}) => {
  const sent: { name: string; body: Record<string, unknown> }[] = []
  // No server of the tests has a registry, so what it says stands here.
  await page.route("**/api/capabilities/*", async (route) => {
    const name = route.request().url().split("/").at(-1) ?? ""
    const body = route.request().postDataJSON() as Record<string, unknown>
    sent.push({ name, body })
    if (name === "experiments_list")
      return route.fulfill({
        json: {
          kind: "done",
          value: {
            older: null,
            experiments: [{ id: "sample-old", title: "An older sample" }],
          },
        },
      })
    return route.fulfill({ json: { kind: "done", value: { done: "Yes." } } })
  })
  const main = await open(page, "/lab/experiments/new")
  await main.getByLabel("Title", { exact: true }).fill("Sell at 65¢, late")
  await main.getByLabel("New subject", { exact: true }).fill("sample rule")
  const register = main.getByRole("button", { name: "Register", exact: true })
  const problem = main
    .getByRole("form", { name: "New experiment" })
    .getByRole("alert")
  await register.click()
  await expect(problem).toHaveText('Fill in "Question".')
  await main.getByLabel("Question", { exact: true }).fill("Does it earn more?")
  await main.getByLabel("Hypothesis", { exact: true }).fill("It earns 1¢.")
  await main.getByLabel("Data", { exact: true }).fill("Made-up books")
  await main.getByLabel("The bar", { exact: true }).fill("abc")
  await register.click()
  await expect(problem).toHaveText('"The bar" has to be a number.')
  await main.getByLabel("The bar", { exact: true }).fill("")
  await register.click()
  await expect(
    main.getByRole("link", { name: "An older sample" })
  ).toBeVisible()
  await expectNoSidewaysScroll(page)
  await looksRight(page, "lab-new-experiment")
  await main
    .getByRole("button", { name: "It is another test, register it" })
    .click()
  await expect(page).toHaveURL(/\/lab\/experiments\/sell-at-65-late$/)
  expect(sent.map(({ name }) => name)).toEqual([
    "experiments_list",
    "experiment_register",
  ])
  expect(sent.at(-1)?.body).toMatchObject({
    ...{ id: "sell-at-65-late", subject: "sample-rule", seen: ["sample-old"] },
    data: { source: "Made-up books", from: null, to: null },
  })
})

test("a new subject can begin with the name of one that exists, and made-up data sends nothing", async ({
  page,
}) => {
  let asked = 0
  await page.route("**/api/capabilities/*", (route) => {
    asked += 1
    return route.abort()
  })
  const main = await open(page, "/lab/experiments?practice")
  await main.getByRole("link", { name: "New experiment" }).click()
  await expect(page).toHaveURL(/\/lab\/experiments\/new\?practice=$/)
  // The list before it can still be in the page, hidden, and has a field "Subject" too.
  const form = main.getByRole("form", { name: "New experiment" })
  const typed = form.getByLabel("New subject", { exact: true })
  // Key by key: on its way the text is a subject of the list.
  await typed.pressSequentially("sample-rule-evening")
  await expect(typed).toHaveValue("sample-rule-evening")
  const subject = form.getByLabel("Subject", { exact: true })
  await subject.selectOption("sample-rule")
  await expect(typed).toHaveCount(0)
  await subject.selectOption({ label: "A new one" })
  await expect(typed).toHaveValue("")
  await typed.pressSequentially("sample-rule-evening")
  await form.getByLabel("Title", { exact: true }).fill("In the evening")
  await form.getByLabel("Question", { exact: true }).fill("Does it earn more?")
  await form.getByLabel("Hypothesis", { exact: true }).fill("It earns 1¢.")
  await form.getByLabel("Data", { exact: true }).fill("Made-up books")
  await form.getByRole("button", { name: "Register", exact: true }).click()
  await expect(form.getByRole("alert")).toHaveText(
    "This page shows made-up data, so nothing was changed."
  )
  expect(asked).toBe(0)
})

test("the page of an experiment has what can be done with it, and made-up data sends nothing", async ({
  page,
}) => {
  let asked = 0
  await page.route("**/api/capabilities/*", (route) => {
    asked += 1
    return route.abort()
  })
  const main = await open(page, "/lab/experiments/sample-wide-books?practice")
  const controls = main.getByRole("region", { name: "Go on" })
  for (const name of [
    "Let an agent work on it",
    "Run its study",
    "Write down how it stands",
    "Write down what followed",
    "Link a strategy version",
  ])
    await controls.getByRole("button", { name, exact: true }).click()
  await expectNoSidewaysScroll(page)
  await looksRight(page, "lab-experiment-controls")
  await controls.getByRole("button", { name: "Start a coding session" }).click()
  await expect(controls.getByRole("alert")).toHaveText(
    "This page shows made-up data, so nothing was changed."
  )
  expect(asked).toBe(0)
})
