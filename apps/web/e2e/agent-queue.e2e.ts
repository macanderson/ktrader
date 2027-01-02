/**
 * Messages that wait for the end of an answer, in the browser. The server's side is made up here
 * and keeps its queue with the same steps as the real one. `server/agent/queue.test.ts` has the
 * real one.
 */
import { expect } from "@playwright/test"
import type { Page } from "@playwright/test"

import {
  type ChatSent,
  type MessageAsked,
  parsePlace,
  placeText,
  type TurnSent,
} from "../lib/agent/conversation"
import type { AgentSettingsShown } from "../lib/agent/provider"
import {
  isDue,
  type QueueAsked,
  type QueueShown,
  type QueueStep,
  stepped,
} from "../lib/agent/queue"
import { accessibilityProblems, openPractice, SCHEMES, test } from "./support"

const SETTINGS: AgentSettingsShown = {
  credentials: [
    {
      ...{ id: "a", name: "Anthropic", provider: "anthropic" },
      ...{ api: "anthropic", endpoint: "https://api.anthropic.com" },
      ...{ model: "newest:opus", effort: "medium", refused: null },
      key: { state: "saved", savedTs: Date.UTC(2026, 11, 30) },
    },
  ],
  claudes: [
    {
      ...{ id: "claude-opus-5-6", name: "Claude Opus 5.6", createdTs: 5 },
      ...{ efforts: ["low", "medium", "high"], thinks: true },
    },
  ],
  isLive: true,
  lacks: [],
}

/** One conversation on a server. The answer that runs ends when the test says so. */
async function server(page: Page) {
  const turns: { id: string; text: string; events: TurnSent[] }[] = []
  let conversation: string | null = null
  let queue: QueueShown = { rev: 0, held: null, items: [] }
  const asked: MessageAsked[] = []
  const steps: QueueAsked[] = []
  let stops = 0

  const isBusy = (): boolean =>
    turns.at(-1)?.events.some(({ type }) => type === "end") === false
  const change = (next: Partial<QueueShown>): void => {
    queue = { ...queue, ...next, rev: queue.rev + 1 }
  }
  function next(): void {
    const [first, ...items] = queue.items
    if (isBusy() || !first || !isDue(queue)) return
    change({ items })
    turns.push({ id: first.id, text: first.text, events: [] })
  }
  function end(text: string, isStopped = false): void {
    turns.at(-1)?.events.push({
      ...{ type: "end", ok: !isStopped, text, costUsd: 0.0021 },
      ...{ models: isStopped ? [] : ["maker/small"] },
      ...(isStopped && { isStopped }),
    })
    next()
  }

  const context = page.context()
  await context.route("**/api/agent/settings", (route) =>
    route.fulfill({ json: SETTINGS })
  )
  await context.route("**/api/agent/message", async (route) => {
    const one = route.request().postDataJSON() as MessageAsked
    asked.push(one)
    conversation = one.conversation
    const isKnown = [...turns, ...queue.items].some(({ id }) => id === one.id)
    const isNow = one.when === "now"
    if (!isKnown && isBusy()) {
      const item = { id: one.id, text: one.message, isNow, isOpen: false }
      change({
        items: isNow ? [item, ...queue.items] : [...queue.items, item],
      })
      if (isNow) end("Stopped.", true)
    } else if (!isKnown)
      turns.push({ id: one.id, text: one.message, events: [] })
    const isQueued = queue.items.some(({ id }) => id === one.id)
    await route.fulfill({
      json: { state: isQueued ? "queued" : "begun", queue },
    })
  })
  await context.route("**/api/agent/queue", async (route) => {
    const step = route.request().postDataJSON() as QueueAsked
    steps.push(step)
    change(stepped(queue, step))
    if (step.kind === "now" && isBusy()) end("Stopped.", true)
    next()
    await route.fulfill({ json: { queue } })
  })
  await context.route("**/api/agent/stop", async (route) => {
    stops++
    change({ held: "stop" })
    if (isBusy()) end("Stopped.", true)
    await route.fulfill({ json: {} })
  })
  await context.route("**/api/agent/chat?*", async (route) => {
    const after = parsePlace(
      new URL(route.request().url()).searchParams.get("after")
    )
    const lines: string[] = []
    const line = (sent: ChatSent, at?: string) =>
      lines.push(`${at ? `id: ${at}\n` : ""}data: ${JSON.stringify(sent)}\n\n`)
    if (conversation === null) line({ type: "none" })
    else {
      if (!after) line({ type: "chat", id: conversation, before: [] })
      line({ type: "queue", ...queue })
      for (const [turn, { id, text, events }] of turns.entries())
        for (const [index, sent] of [
          { type: "asked", id, text } as const,
          ...events,
        ].entries()) {
          const place = { turn, parts: index + 1 }
          const isNew =
            !after ||
            turn > after.turn ||
            (turn === after.turn && place.parts > after.parts)
          if (isNew) line(sent, placeText(place))
        }
      line({ type: "here" })
    }
    await route.fulfill({
      contentType: "text/event-stream",
      body: lines.join(""),
    })
  })
  return {
    asked,
    steps,
    end,
    /** Somebody does this on another page. */
    elsewhere: (step: QueueStep): void => change(stepped(queue, step)),
    /** Waits for the message that it answers, which can still be on its way. */
    async says(...events: TurnSent[]): Promise<void> {
      await expect.poll(() => turns.length).toBeGreaterThan(0)
      turns.at(-1)?.events.push(...events)
    },
    get stops() {
      return stops
    },
    get sent(): string[] {
      return turns.map(({ text }) => text)
    },
  }
}

const input = (page: Page) =>
  page.getByLabel("Message to K Agent", { exact: true })
const waiting = (page: Page) =>
  page.getByRole("region", { name: "Messages that wait" })
const rows = (page: Page) => waiting(page).getByRole("listitem")
const openAgent = (page: Page) =>
  page.getByRole("button", { name: "K Agent", exact: true }).click()
async function write(page: Page, ...texts: string[]): Promise<void> {
  for (const text of texts) {
    await input(page).fill(text)
    await input(page).press("Enter")
  }
}
/** With `E2E_PICTURES`, a folder, the tests leave pictures there for a pull request. */
async function takePicture(page: Page, name: string): Promise<void> {
  if (!process.env.E2E_PICTURES) return
  await page.screenshot({
    path: `${process.env.E2E_PICTURES}/${test.info().project.name}-${name}.png`,
  })
}

test("lets messages wait, changes them, and sends them one after the other", async ({
  page,
}) => {
  const agent = await server(page)
  await openPractice(page, "/")
  await openAgent(page)
  await write(page, "First")
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible()
  await write(page, "Second", "Third", "Fourth")
  await expect(rows(page)).toHaveCount(3)
  await expect(input(page)).toHaveValue("")
  // A row is there before its request is.
  await expect
    .poll(() => agent.asked.map(({ when }) => when))
    .toEqual([undefined, "queued", "queued", "queued"])

  await page.getByRole("button", { name: "Move up: Third" }).click()
  await expect(rows(page).nth(0)).toContainText("Third")
  await page.getByRole("button", { name: "Move down: Third" }).click()
  await expect(rows(page).nth(1)).toContainText("Third")
  await page.getByRole("button", { name: "Remove: Fourth" }).click()
  await expect(rows(page)).toHaveCount(2)

  await page.getByRole("button", { name: "Edit: Second" }).click()
  const edit = page.getByLabel("Edit the message")
  await expect(edit).toBeFocused()
  // Escape ends the edit alone.
  await edit.fill("Nothing of this")
  await edit.press("Escape")
  await expect(rows(page).nth(0)).toContainText("Second")
  await page.getByRole("button", { name: "Edit: Second" }).click()
  await edit.fill("Second, but better")
  await edit.press("Enter")
  await expect(rows(page).nth(0)).toContainText("Second, but better")
  expect(agent.stops).toBe(0)

  // It is there after a reload, and in another tab.
  await page.reload()
  await openAgent(page)
  await expect(rows(page)).toHaveCount(2)
  await expect(rows(page).nth(0)).toContainText("Second, but better")

  agent.end("One.")
  await expect(page.getByText("One.")).toBeVisible()
  await expect(rows(page)).toHaveCount(1)
  agent.end("Two.")
  await expect(page.getByText("Two.")).toBeVisible()
  await expect(waiting(page)).toHaveCount(0)
  agent.end("Three.")
  await expect(page.getByText("Three.")).toBeVisible()
  await expect
    .poll(() => agent.sent)
    .toEqual(["First", "Second, but better", "Third"])
})

test("interrupts with a message that waits, with a button and with the keyboard", async ({
  page,
}) => {
  const agent = await server(page)
  await openPractice(page, "/")
  await openAgent(page)
  await write(page, "First")
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible()
  await agent.says(
    { type: "answer", again: false },
    { type: "text", text: "I have read both bots." }
  )
  await expect(page.getByText("I have read both bots.")).toBeVisible()
  await write(page, "Second", "Third")
  await expect(rows(page)).toHaveCount(2)
  await rows(page)
    .filter({ hasText: "Third" })
    .getByRole("button", { name: "Send now" })
    .dblclick()
  await expect(rows(page)).toHaveCount(1)
  // What was written stays.
  await expect(page.getByText("I have read both bots.")).toBeVisible()
  await expect.poll(() => agent.sent).toEqual(["First", "Third"])

  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible()
  await input(page).fill("Fourth")
  const now = page.locator("form").getByRole("button", { name: "Send now" })
  const isPhone = test.info().project.name === "phone"
  // A phone has no such key.
  await expect(now.locator("kbd")).toBeVisible({ visible: !isPhone })
  await input(page).press("Control+Enter")
  await expect.poll(() => agent.sent).toEqual(["First", "Third", "Fourth"])
  await expect(rows(page)).toHaveCount(1)
  // With nothing written it sends the first one that waits.
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible()
  await input(page).press("Control+Enter")
  await expect
    .poll(() => agent.sent)
    .toEqual(["First", "Third", "Fourth", "Second"])
  await expect(waiting(page)).toHaveCount(0)
})

test("takes a double click for one, also where the buttons change places", async ({
  page,
}) => {
  const agent = await server(page)
  await openPractice(page, "/")
  await openAgent(page)
  await input(page).fill("First")
  // Stop comes where this was.
  await page.getByRole("button", { name: "Send", exact: true }).dblclick()
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible()
  await write(page, "Second", "Third")
  await input(page).fill("Fourth")
  await page.getByRole("button", { name: "Add to the queue" }).dblclick()
  await expect(rows(page)).toHaveCount(3)
  await page.getByRole("button", { name: "Remove: Second" }).dblclick()
  await expect(rows(page)).toHaveCount(2)
  await expect.poll(() => agent.steps).toHaveLength(1)
  await rows(page)
    .filter({ hasText: "Fourth" })
    .getByRole("button", { name: "Send now" })
    .dblclick()
  await expect.poll(() => agent.sent).toEqual(["First", "Fourth"])
  await expect(rows(page)).toHaveCount(1)
  await expect.poll(() => agent.asked).toHaveLength(4)
  expect(agent.stops).toBe(0)
})

test("stops with Escape and sends nothing until Resume", async ({ page }) => {
  const agent = await server(page)
  await openPractice(page, "/")
  await openAgent(page)
  await write(page, "First")
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible()
  await write(page, "Second")
  await expect(rows(page)).toHaveCount(1)
  await input(page).press("Escape")
  await expect(waiting(page)).toContainText("Paused.")
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0)
  await expect.poll(() => agent.stops).toBe(1)
  expect(agent.sent).toEqual(["First"])
  await page.getByRole("button", { name: "Resume" }).click()
  await expect.poll(() => agent.sent).toEqual(["First", "Second"])
  agent.end("Two.")
  await expect(page.getByText("Two.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible()
  // Nothing runs, so it closes the panel now.
  await input(page).press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  expect(agent.stops).toBe(1)
})

test("loses nothing of an edit when another button or another page ends it", async ({
  page,
}) => {
  const agent = await server(page)
  await openPractice(page, "/")
  await openAgent(page)
  await write(page, "First")
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible()
  await write(page, "Buy", "Look")
  await expect(rows(page)).toHaveCount(2)
  const edit = page.getByLabel("Edit the message")
  await page.getByRole("button", { name: "Edit: Look" }).click()
  await edit.fill("Look at Bitcoin")
  await page.getByRole("button", { name: "Edit: Buy" }).click()
  await expect(rows(page).nth(1)).toContainText("Look at Bitcoin")
  await edit.fill("Do not buy")
  await page.getByRole("button", { name: "Stop" }).click()
  await expect(waiting(page)).toContainText("Paused.")
  await page.getByRole("button", { name: "Resume" }).click()
  await expect.poll(() => agent.sent).toEqual(["First", "Do not buy"])

  await page.getByRole("button", { name: "Edit: Look at Bitcoin" }).click()
  await edit.fill("Look at Ether")
  await expect.poll(() => agent.asked).toHaveLength(3)
  const id = agent.asked.at(-1)?.id ?? ""
  agent.elsewhere({ kind: "remove", id })
  await expect(waiting(page)).toHaveCount(0)
  await expect(input(page)).toHaveValue("Look at Ether")
})

test("leaves the answer alone when Escape is pressed in the list of sessions", async ({
  page,
}) => {
  const agent = await server(page)
  await openPractice(page, "/")
  await openAgent(page)
  await write(page, "First")
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible()
  await page.getByRole("button", { name: "Sessions" }).click()
  await expect(page.getByRole("heading", { name: "Sessions" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await openAgent(page)
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible()
  expect(agent.stops).toBe(0)
})

for (const colorScheme of SCHEMES)
  test(`has a queue that everybody can read, ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme })
    const agent = await server(page)
    await openPractice(page, "/")
    await openAgent(page)
    await write(page, "How are both bots doing today?")
    await expect(page.getByRole("button", { name: "Stop" })).toBeVisible()
    await agent.says(
      {
        ...{ type: "tool", id: "1", title: "Read the status" },
        ...{ state: "started", input: "{}" },
      },
      {
        ...{ type: "tool", id: "1", title: "Read the status" },
        ...{ state: "done", output: "{}", ms: 420 },
      },
      { type: "answer", again: false },
      { type: "text", text: "Both are up. I look at their trades now." }
    )
    await write(
      page,
      "Then compare them with last week, and say which coin did best in each of them",
      "Draw Bitcoin over the last 6 hours"
    )
    await expect(rows(page)).toHaveCount(2)
    await expect(page.getByText("Both are up.")).toBeVisible()
    await input(page).fill("Only the paper bot, please")
    expect(await accessibilityProblems(page)).toEqual([])
    await takePicture(page, `${colorScheme}-queue`)

    await page.getByRole("button", { name: /^Edit: Draw/ }).click()
    await expect(page.getByLabel("Edit the message")).toBeFocused()
    expect(await accessibilityProblems(page)).toEqual([])
    await takePicture(page, `${colorScheme}-queue-edit`)
    await page.getByRole("button", { name: "Cancel" }).click()

    await page.getByRole("button", { name: "Stop" }).click()
    await expect(waiting(page)).toContainText("Paused.")
    expect(await accessibilityProblems(page)).toEqual([])
    // Nothing is wider than the panel.
    const list = waiting(page)
    expect(
      await list.evaluate((box) => box.scrollWidth - box.clientWidth)
    ).toBe(0)
    await takePicture(page, `${colorScheme}-queue-paused`)
  })
