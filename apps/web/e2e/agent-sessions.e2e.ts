import { expect } from "@playwright/test"
import type { Page } from "@playwright/test"

import type { Transcript, TurnSent } from "../lib/agent/conversation"
import type { SessionRow, SessionStatus } from "../lib/agent/sessions"
import { type FakeSessions, fakeSessions, placeOf } from "./agent-sessions"
import {
  accessibilityProblems,
  buttons,
  openPractice,
  SCHEMES,
  test,
} from "./support"

/** The list of sessions in the agent's drawer, and what can be done with an answer. */
const HOUR = 3_600_000
const DAY = 24 * HOUR
/** The middle of the month before last, so that all old ones are in one month on any day. */
const OLD_MS = ((now) =>
  now.getTime() - Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 15))(
  new Date()
)

const row = (
  id: string,
  title: string,
  ageMs: number,
  over: Partial<SessionRow> = {}
): SessionRow => ({
  ...{ kind: "chat", id, title, topic: "markets", status: "done", note: null },
  ...{ updatedTs: Date.now() - ageMs, isArchived: false, from: null },
  coding: null,
  ...over,
})
const coding = (
  id: string,
  title: string,
  ageMs: number,
  status: SessionStatus,
  costUsd: number,
  over: Partial<SessionRow> = {}
): SessionRow =>
  row(id, title, ageMs, {
    ...{ kind: "coding", topic: "app", status },
    coding: {
      ...{ repository: "owner/project", costUsd, pull: null },
      isCostReported: costUsd !== 4.1,
    },
    ...over,
  })

/** One of each state, and more than one page of old ones. */
const rows = (): SessionRow[] => [
  coding("w", "Repair the chart on the page of results", 60_000, "working", 2),
  coding("q", "Draw the spread below the price", 120_000, "queued", 0),
  coding("a", "Move the recorder to a larger disk", 2 * HOUR, "waiting", 4.1, {
    note: "May the recorder pause for a minute while the disk grows?",
  }),
  coding("f", "Show fees beside each trade", 180_000, "failed", 0.42, {
    note: "The model's account has no credit left.",
  }),
  row("c1", "How does Bitcoin look right now?", 240_000),
  row("c2", "Which paper bot made the most trades today?", DAY + HOUR, {
    topic: "strategies",
  }),
  coding("d", "Add gold to the page of markets", 3 * DAY, "done", 7.25),
  ...Array.from({ length: 24 }, (_, n) =>
    row(`old${n}`, `An older talk, number ${n + 1}`, OLD_MS + n * HOUR)
  ),
  row("put-away", "A talk that is put away", 5 * DAY, { isArchived: true }),
]

const end = (text: string): TurnSent => ({
  ...{ type: "end", ok: true, text, costUsd: 0.002, models: ["maker/small"] },
})
const turns: Transcript["turns"] = [
  {
    ...{ id: "t1", askedTs: 1, message: "How does Bitcoin look right now?" },
    events: [
      { type: "tool", id: "1", title: "Read the price", state: "done" },
      end("It rose a little."),
    ],
  },
  {
    ...{ id: "t2", askedTs: 2, message: "And since yesterday?" },
    events: [
      { type: "question", text: "From the close or from the open?" },
      end("From the close or from the open?"),
    ],
  },
]
const chats = (): FakeSessions["chats"] => ({
  c1: { before: [], earlier: 0, from: null, turns, place: placeOf(turns) },
})

const open = async (page: Page): Promise<void> => {
  await openPractice(page, "/")
  await page.getByRole("button", { name: "K Agent", exact: true }).click()
  await page.getByRole("button", { name: "Sessions" }).click()
  await expect(list(page)).toBeVisible()
  // The panel slides in from the right. Until it is there all in it lies beyond the edge.
  await page
    .getByRole("dialog")
    .filter({ has: list(page) })
    .evaluate((panel) =>
      Promise.allSettled(panel.getAnimations().map(({ finished }) => finished))
    )
}
const list = (page: Page) =>
  page.getByRole("region", { name: "Sessions", exact: true })
const rowOf = (page: Page, title: string) =>
  list(page).getByRole("listitem").filter({ hasText: title })
const group = (page: Page, title: string) =>
  list(page).getByRole("button", { name: new RegExp(`^${title} \\d`) })
const picture = async (page: Page, name: string): Promise<void> => {
  if (!process.env.E2E_PICTURES) return
  await page.screenshot({
    path: `${process.env.E2E_PICTURES}/${test.info().project.name}-${name}.png`,
  })
}

for (const colorScheme of SCHEMES)
  test(`shows every state, in groups, and no more than a few rows, ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme })
    await fakeSessions(page, { rows: rows() })
    await open(page)
    await expect(group(page, "Waits for you")).toBeVisible()
    for (const [title, state] of [
      ["Repair the chart", "Working"],
      ["Draw the spread", "In the queue"],
      ["Move the recorder", "Waits for you"],
      ["Show fees", "Failed"],
    ] as const)
      await expect(rowOf(page, title)).toContainText(state)
    await expect(rowOf(page, "Show fees")).toContainText("no credit left")
    await expect(rowOf(page, "Move the recorder")).toContainText("about $4.10")
    await expect(list(page)).toContainText(
      "5 coding sessions, about $13.77 in total"
    )
    // The put-away one is only counted.
    await expect(rowOf(page, "put away")).toHaveCount(0)
    expect(await list(page).getByRole("listitem").count()).toBeLessThan(12)
    expect(await accessibilityProblems(page)).toEqual([])
    await picture(page, `time-${colorScheme}`)

    await list(page).getByRole("button", { name: "Topic", exact: true }).click()
    await expect(group(page, "App and code")).toBeVisible()
    // The rows of the groups above fill the screen. Closed, it still says what goes on in it.
    const isOpen = (is: boolean) =>
      expect(group(page, "App and code")).toHaveAttribute(
        "aria-expanded",
        String(is)
      )
    await isOpen(false)
    await expect(group(page, "App and code")).toContainText("Failed")
    await expect(group(page, "App and code")).toContainText("Working")
    await expect(rowOf(page, "Show fees")).toHaveCount(0)
    await picture(page, `topic-${colorScheme}`)
    await group(page, "App and code").click()
    await expect(rowOf(page, "Show fees")).toBeVisible()
    await group(page, "Markets and data").click()
    await expect(rowOf(page, "An older talk")).toHaveCount(0)
    await isOpen(true)
    await picture(page, `topic-open-${colorScheme}`)
    // Both choices are still there after a reload.
    await page.reload()
    await page.getByRole("button", { name: "K Agent", exact: true }).click()
    await page.getByRole("button", { name: "Sessions" }).click()
    await isOpen(true)
    await expect(group(page, "Markets and data")).toHaveAttribute(
      "aria-expanded",
      "false"
    )
  })

test("reads ten more rows at a time, from the server", async ({ page }) => {
  const fake = await fakeSessions(page, { rows: rows() })
  await open(page)
  await list(page).getByRole("button", { name: "Chats", exact: true }).click()
  await expect(rowOf(page, "Show fees")).toHaveCount(0)
  const older = rowOf(page, "An older talk")
  const before = await older.count()
  expect(before).toBeGreaterThan(0)
  const more = list(page).getByRole("button", { name: /^Read more of/ })
  await more.click()
  await expect(older).toHaveCount(before + 10)
  expect(fake.asked.some((one) => one.includes("cursor="))).toBe(true)
  await more.click()
  await expect(older).toHaveCount(24)
  await expect(more).toHaveCount(0)
})

test("archives, brings back, moves and deletes", async ({ page }) => {
  const fake = await fakeSessions(page, { rows: rows() })
  await open(page)
  const pick = async (title: string, entry: string): Promise<void> => {
    await page.getByRole("button", { name: `More for ${title}` }).click()
    await page
      .getByRole("menu", { name: `More for ${title}` })
      .getByRole("menuitem", { name: entry, exact: true })
      .click()
  }
  const TITLE = "Add gold to the page of markets"
  await pick(TITLE, "Archive")
  await expect(rowOf(page, TITLE)).toHaveCount(0)
  await list(page).getByRole("button", { name: "Show archived (2)" }).click()
  await expect(rowOf(page, TITLE)).toBeVisible()
  await rowOf(page, TITLE).scrollIntoViewIfNeeded()
  await picture(page, "archived")
  await pick(TITLE, "Bring back")
  await expect(
    list(page).getByRole("button", { name: /^Archived 1/ })
  ).toBeVisible()

  await page.getByRole("button", { name: `More for ${TITLE}` }).click()
  await expect(
    page.getByRole("menuitemradio", { name: "App and code" })
  ).toBeChecked()
  await page.getByRole("menuitemradio", { name: "Markets and data" }).click()
  await expect
    .poll(() => fake.changes.at(-1))
    .toMatchObject({ do: "topic", id: "d", topic: "markets" })

  const WORKS = "Repair the chart on the page of results"
  await pick(WORKS, "Delete")
  const sure = page.getByRole("dialog", { name: /coding session/ })
  await expect(sure).toContainText(WORKS)
  await expect(sure).toContainText("cannot be undone")
  await expect(sure).toContainText("stay on GitHub")
  await picture(page, "delete")
  await sure.getByRole("button", { name: "Stop and delete" }).click()
  await expect(sure).toHaveCount(0)
  await expect(rowOf(page, WORKS)).toHaveCount(0)
  expect(fake.changes.at(-1)).toEqual({ do: "delete", kind: "coding", id: "w" })
})

test("opens a conversation, copies an answer and branches from it", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const copied: string[] = []
    Object.assign(window, { copied })
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: (text: string) => Promise.resolve(copied.push(text)),
      },
    })
  })
  const fake = await fakeSessions(page, { rows: rows(), chats: chats() })
  await open(page)
  await rowOf(page, "How does Bitcoin look").getByRole("button").first().click()
  await expect(list(page)).toHaveCount(0)
  await expect(page.getByText("It rose a little.")).toBeVisible()
  await expect(page.getByText("It asks you")).toBeVisible()
  await page.getByRole("button", { name: "Copy this answer" }).first().click()
  await expect(page.getByText("Copied", { exact: true })).toBeVisible()
  expect(await page.evaluate("window.copied")).toEqual(["It rose a little."])
  await picture(page, "answer")
  expect(await accessibilityProblems(page)).toEqual([])

  await page
    .getByRole("button", { name: /^Branch into/ })
    .first()
    .click()
  await expect(page.getByText("Branched from")).toBeVisible()
  await expect(page.getByText("It rose a little.")).toBeVisible()
  await expect(page.getByText("And since yesterday?")).toHaveCount(0)
  expect(fake.changes.at(-1)).toMatchObject({
    ...{ do: "branch", id: "c1", after: { turn: "t1" } },
  })
  await picture(page, "branch")
  await page
    .getByRole("button", { name: "How does Bitcoin look right now?" })
    .click()
  await expect(page.getByText("And since yesterday?")).toBeVisible()
})

test("shows a coding session, and writes to it", async ({ page }) => {
  const fake = await fakeSessions(page, {
    rows: rows(),
    entries: [
      { kind: "asked", text: "Move the recorder to a larger disk." },
      ...Array.from({ length: 12 }, (_, n) => ({
        kind: "did" as const,
        text: `bash: echo step ${n + 1}\nthe second line of a longer step`,
      })),
      { kind: "said", text: "The new disk is there." },
    ],
  })
  await open(page)
  await rowOf(page, "Move the recorder").getByRole("button").first().click()
  const session = page.getByRole("region", { name: "Coding session" })
  await expect(session).toContainText("The new disk is there.")
  await expect(session).toContainText("It asks you")
  await expect(session).toContainText("about $4.10")
  await expect(
    session.getByText("Move the recorder to a larger disk.", { exact: true })
  ).toHaveCount(0)
  await session.getByRole("button", { name: "Show earlier" }).click()
  await expect(
    session.getByText("Move the recorder to a larger disk.", { exact: true })
  ).toBeVisible()
  await expect(session.getByText("second line").first()).toBeHidden()
  await session.getByText("bash: echo step 12", { exact: true }).click()
  await expect(session.getByText("second line").last()).toBeVisible()
  expect(await accessibilityProblems(page)).toEqual([])
  await picture(page, "coding")
  await session.getByLabel("Message to the coding session").fill("Yes, do it.")
  await session.getByRole("button", { name: "Send" }).click()
  await expect(session.getByText("Yes, do it.")).toBeVisible()
  await expect(session).not.toContainText("It asks you")
  await session.getByRole("button", { name: "Stop the session" }).click()
  await expect(session).toContainText("Stopped")
  expect(fake.changes.map((change) => change.do)).toEqual(["send", "stop"])
  await page.keyboard.press("Tab")
  await session.getByRole("button", { name: "Back to the sessions" }).click()
  await expect(list(page)).toBeVisible()
})

test("says so when there is nothing, or when a part is missing", async ({
  page,
}) => {
  const fake = await fakeSessions(page)
  await open(page)
  await expect(list(page)).toContainText("No sessions yet.")
  await picture(page, "empty")
  fake.problem = "The server for coding did not answer."
  await list(page).getByRole("button", { name: "Coding", exact: true }).click()
  await expect(list(page).getByRole("alert")).toContainText("did not answer")
  // The keyboard gets there and back.
  await list(page).getByRole("button", { name: "Back to" }).press("Enter")
  await expect(list(page)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Sessions" })).toBeFocused()
  await expect(
    page.getByLabel("Message to K Agent", { exact: true })
  ).toBeVisible()
})

test("fits a narrow phone, with room for a finger", async ({ page }) => {
  test.skip(test.info().project.name !== "phone", "only a phone is narrow")
  await page.setViewportSize({ width: 360, height: 740 })
  await fakeSessions(page, { rows: rows(), chats: chats() })
  await open(page)
  await expect(rowOf(page, "Show fees")).toBeVisible()
  const tooWide = await list(page).evaluate((top) =>
    [top, ...top.querySelectorAll("*")]
      .filter((one) => one.getBoundingClientRect().right > window.innerWidth)
      .map((one) => one.outerHTML.slice(0, 120))
  )
  expect(tooWide).toEqual([])
  const FINGER = 44
  const small: string[] = []
  for (const one of await buttons(list(page)).all()) {
    const box = await one.boundingBox()
    if (box && Math.min(box.height, box.width) < FINGER - 0.5)
      small.push(await one.innerText())
  }
  expect(small).toEqual([])
  await picture(page, "narrow")
})
