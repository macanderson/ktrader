import type { ApprovalCard } from "@ktrader/capabilities/approval"
import type { Chart } from "@ktrader/capabilities/chart"
import { expect } from "@playwright/test"
import type { Page, Request } from "@playwright/test"

import {
  type ChatSent,
  type MessageAsked,
  parsePlace,
  placeText,
  type StopAsked,
  type TurnSent,
} from "../lib/agent/conversation"
import type {
  AgentSettingsAsked,
  AgentSettingsShown,
  CredentialShown,
  TestShown,
} from "../lib/agent/provider"
import { PROVIDER_NAMES } from "../lib/agent/provider"
import { fakeSessions } from "./agent-sessions"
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

/**
 * The server's side of a conversation: it answers the messages with these, one after the other, and
 * keeps what was sent. What is added to `turns` later arrives when the page connects again.
 */
async function answers(page: Page, ...turns: TurnSent[][]) {
  const asked: MessageAsked[] = []
  await page.route("**/api/agent/message", async (route) => {
    const one = route.request().postDataJSON() as MessageAsked
    if (!asked.some(({ id }) => id === one.id)) asked.push(one)
    await route.fulfill({ json: {} })
  })
  await page.route("**/api/agent/chat?*", async (route) => {
    const query = new URL(route.request().url()).searchParams
    const first = asked[0]
    const id = query.get("conversation") ?? first?.conversation
    if (!first || id !== first.conversation)
      return route.fulfill({
        contentType: "text/event-stream",
        body: `data: ${JSON.stringify({ type: "none" } satisfies ChatSent)}\n\n`,
      })
    const after = parsePlace(query.get("after"))
    const lines: string[] = []
    const line = (sent: ChatSent, at?: string) =>
      lines.push(`${at ? `id: ${at}\n` : ""}data: ${JSON.stringify(sent)}\n\n`)
    if (!after) line({ type: "chat", id: first.conversation, before: [] })
    for (const [turn, { id: name, message }] of asked.entries())
      for (const [index, sent] of [
        { type: "asked", id: name, text: message } as const,
        ...(turns[turn] ?? []),
      ].entries()) {
        const parts = index + 1
        const isNew =
          !after ||
          turn > after.turn ||
          (turn === after.turn && parts > after.parts)
        if (isNew) line(sent, placeText({ turn, parts }))
      }
    line({ type: "here" })
    await route.fulfill({
      contentType: "text/event-stream",
      body: lines.join(""),
    })
  })
  return asked
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const
const claude = (id: string, name: string, createdTs: number) => ({
  id,
  name,
  createdTs,
  efforts: [...EFFORTS],
  thinks: true,
})
/** One key of the list, as the server shows it. */
const credential = (over: Partial<CredentialShown> = {}): CredentialShown => ({
  id: "a",
  name: "Anthropic",
  provider: "anthropic",
  api: "anthropic",
  endpoint: "https://api.anthropic.com",
  model: "newest:opus",
  effort: "medium",
  key: { state: "saved", savedTs: Date.UTC(2026, 11, 30) },
  refused: null,
  ...over,
})
const ROUTER = credential({
  id: "b",
  name: "OpenRouter",
  provider: "openrouter",
  api: "openai",
  endpoint: "https://openrouter.ai/api/v1",
  model: "maker/one",
})

/** The settings of the agent, kept by the test in place of the server. No key is ever in an answer. */
async function settings(page: Page, ...credentials: CredentialShown[]) {
  let shown: AgentSettingsShown = {
    credentials,
    claudes: [
      claude("claude-opus-5-6", "Claude Opus 5.6", 5),
      claude("claude-sonnet-5-6", "Claude Sonnet 5.6", 4),
      claude("claude-opus-5-5", "Claude Opus 5.5", 3),
    ],
    isLive: true,
    lacks: [],
  }
  const asked: AgentSettingsAsked[] = []
  const changed = (one: AgentSettingsAsked): CredentialShown[] => {
    const list = shown.credentials
    if (one.kind === "remove") return list.filter(({ id }) => id !== one.id)
    if (one.kind === "order")
      return one.ids.flatMap((id) => list.filter((key) => key.id === id))
    if (one.kind === "test") return list
    const { provider, api, endpoint, model, effort } = one
    const before = list.find(({ id }) => id === one.id)
    const next = credential({
      ...before,
      ...{ provider, api, endpoint, model, effort },
      id: one.id ?? `new-${asked.length}`,
      name: one.name || PROVIDER_NAMES[provider],
    })
    if (before) return list.map((key) => (key === before ? next : key))
    return one.place === "first" ? [next, ...list] : [...list, next]
  }
  await page.route("**/api/agent/settings", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: shown })
    const one = route.request().postDataJSON() as AgentSettingsAsked
    asked.push(one)
    if (one.kind === "test")
      return route.fulfill({
        json: { works: true, text: "It works." } satisfies TestShown,
      })
    shown = { ...shown, credentials: changed(one) }
    return route.fulfill({ json: shown })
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
  await page.getByLabel("Message to K Agent", { exact: true }).fill(text)
  await page.getByRole("button", { name: "Send" }).click()
}
/** With `E2E_PICTURES`, a folder, the tests leave pictures there for a pull request. */
async function takePicture(
  page: Page,
  colorScheme: string,
  name: string
): Promise<void> {
  if (!process.env.E2E_PICTURES) return
  // The panel slides in. A spinner never ends.
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((one) =>
          Number.isFinite(one.effect?.getComputedTiming().endTime)
        )
        .map((one) => one.finished)
    )
  )
  await page.screenshot({
    path: `${process.env.E2E_PICTURES}/${test.info().project.name}-${colorScheme}-${name}.png`,
  })
}
// The list of sessions has tests of its own in `agent-sessions.e2e.ts`.
test.beforeEach(({ page }) => fakeSessions(page))
const openAgent = (page: Page) =>
  page.getByRole("button", { name: "K Agent", exact: true }).click()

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

/** An answer with everything in it, as the page is sent it. */
const worked = (): TurnSent[] => [
  {
    type: "thinking",
    text: "The owner wants both bots, so I read the status.",
  },
  {
    type: "tool",
    id: "1",
    title: "Read the journal",
    state: "started",
    input: JSON.stringify({ bot: "paper", days: 3 }),
  },
  {
    type: "tool",
    id: "1",
    title: "Read the journal",
    state: "done",
    ms: 1_420,
    output: JSON.stringify({
      bot: "paper",
      isOn: true,
      trades: ["Bitcoin", "Ether", "Solana"].map((coin, index) => ({
        coin,
        price: 0.91 + index / 100,
        result: 1.25 * (index - 1),
      })),
      note: "Long words. ".repeat(40),
    }),
  },
  {
    type: "tool",
    id: "2",
    title: "Start the bot",
    state: "started",
    input: JSON.stringify({ bot: "real" }),
    isChange: true,
  },
  {
    type: "tool",
    id: "2",
    title: "Start the bot",
    state: "failed",
    output: JSON.stringify("The bot has no strategy yet."),
    ms: 210,
  },
  end(
    [
      "The **paper bot** made `3` trades. See [the journal](/journal) and <b>this</b>.",
      "",
      "- **Won**: 1",
      "- **Lost**: 1",
      "",
      "| Coin | Result |",
      "| --- | ---: |",
      "| Bitcoin | -$1.25 |",
      "| Solana | $1.25 |",
    ].join("\n")
  ),
]

for (const colorScheme of SCHEMES)
  test(`writes on white, and keeps its steps closed until they are opened, ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme })
    await settings(page, credential())
    await answers(page, worked())
    await openPractice(page, "/")
    await openAgent(page)
    await say(page, "How are the bots?")
    const panel = page.getByRole("dialog", { name: "K Agent", exact: true })
    const picture = (name: string) => takePicture(page, colorScheme, name)
    const answer = panel.locator(".paper").filter({ hasText: "The paper bot" })
    await expect(answer.getByRole("table")).toBeVisible()
    await expect(answer.locator("strong").first()).toHaveText("paper bot")
    await expect(answer).toContainText("<b>this</b>")
    const input = page.getByLabel("Message to K Agent", { exact: true })
    for (const box of [answer, panel.locator("form .paper")])
      expect(
        await box.evaluate((element) => {
          const canvas = new OffscreenCanvas(1, 1).getContext("2d")
          if (!canvas) return null
          canvas.fillStyle = getComputedStyle(element).backgroundColor
          canvas.fillRect(0, 0, 1, 1)
          return [...canvas.getImageData(0, 0, 1, 1).data]
        })
      ).toEqual([255, 255, 255, 255])
    // A change that failed says so without being opened.
    await expect(panel.getByText("The bot has no strategy yet.")).toBeVisible()
    const steps = panel.locator("button[aria-expanded]")
    await expect(steps).toHaveCount(3)
    for (const step of await steps.all())
      await expect(step).toHaveAttribute("aria-expanded", "false")
    await expect(panel.getByText("Long words.")).toHaveCount(0)
    await input.fill("One line\nand another\nand a third")
    expect(await accessibilityProblems(page)).toEqual([])
    await picture("steps-closed")
    const journal = panel.getByRole("button", { name: /^Read the journal/ })
    await journal.focus()
    await page.keyboard.press("Enter")
    await expect(journal).toHaveAttribute("aria-expanded", "true")
    const output = panel.getByRole("region", { name: "Output" })
    await expect(output.getByRole("table")).toContainText("Solana")
    await output.getByRole("button", { name: "Show all" }).click()
    await expect(
      output.getByRole("button", { name: "Show less" })
    ).toBeVisible()
    await output.getByRole("button", { name: "Show less" }).click()
    await journal.scrollIntoViewIfNeeded()
    expect(await accessibilityProblems(page)).toEqual([])
    await picture("steps-open")
    await output.getByRole("button", { name: "Raw JSON" }).click()
    await expect(output.getByLabel("Output as raw JSON")).toContainText(
      '"coin": "Solana"'
    )
    // Nothing is wider than the panel.
    expect(
      await panel
        .getByRole("log")
        .evaluate((log) => log.scrollWidth <= log.clientWidth)
    ).toBe(true)
  })

test("stays where somebody reads while an answer comes in, and leads to the newest", async ({
  page,
}) => {
  const turn: TurnSent[] = []
  await answers(page, turn)
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "ktrader-agent",
      JSON.stringify({
        id: "long",
        items: [
          { kind: "agent", text: "A line of an old answer.\n\n".repeat(60) },
        ],
      })
    )
  )
  await openPractice(page, "/")
  await openAgent(page)
  const log = page.getByRole("log")
  const toTheNewest = page.getByRole("button", { name: "Go to the newest" })
  const isAtEnd = () =>
    log.evaluate(
      (box) => box.scrollHeight - box.scrollTop - box.clientHeight < 2
    )
  await expect.poll(isAtEnd).toBe(true)
  await expect(toTheNewest).toHaveCount(0)
  await log.evaluate((box) => (box.scrollTop = 0))
  await expect(toTheNewest).toBeVisible()
  // What the owner writes is always brought into sight.
  await say(page, "And now?")
  await expect.poll(isAtEnd).toBe(true)
  await log.evaluate((box) => (box.scrollTop = 0))
  await expect(toTheNewest).toBeVisible()
  turn.push(end("The newest words."))
  await expect(page.getByText("The newest words.")).toBeAttached()
  expect(await log.evaluate((box) => box.scrollTop)).toBe(0)
  await toTheNewest.click()
  await expect.poll(isAtEnd).toBe(true)
  await expect(toTheNewest).toHaveCount(0)
})

test("stays where somebody reads when more comes before the browser tells of the scroll", async ({
  page,
}) => {
  const turn: TurnSent[] = []
  await answers(page, turn)
  await openPractice(page, "/")
  await openAgent(page)
  const log = page.getByRole("log")
  await say(page, "A line of a long question. ".repeat(300))
  await expect
    .poll(() =>
      log.evaluate(
        (box) =>
          box.scrollTop > 200 &&
          box.scrollHeight - box.scrollTop - box.clientHeight < 2
      )
    )
    .toBe(true)
  // A scroll event comes a frame late at best, and later on a slow phone. Here it never comes.
  await log.evaluate((box) => {
    window.addEventListener(
      "scroll",
      (event) => event.stopImmediatePropagation(),
      true
    )
    box.scrollTop = 0
  })
  turn.push(end("The newest words."))
  await expect(page.getByText("The newest words.")).toBeAttached()
  expect(await log.evaluate((box) => box.scrollTop)).toBe(0)
})

test("opens a conversation that was saved before steps had an output", async ({
  page,
}) => {
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "ktrader-agent",
      JSON.stringify({
        id: "old",
        items: [
          { kind: "user", text: "Is it on?" },
          { kind: "tool", id: "1", title: "Read the status", state: "done" },
          { kind: "agent", text: "It is on." },
        ],
      })
    )
  )
  await openPractice(page, "/")
  await openAgent(page)
  await expect(page.getByText("Read the status")).toBeVisible()
  await expect(page.getByText("It is on.")).toBeVisible()
})

test("goes on with an answer after the page was left, in a new tab too, and stops only by its button", async ({
  page,
  context,
}) => {
  const turn: TurnSent[] = [
    { type: "answer", again: false },
    { type: "text", text: "I look. " },
  ]
  await answers(page, turn)
  const stops: StopAsked[] = []
  await context.route("**/api/agent/stop", async (route) => {
    stops.push(route.request().postDataJSON() as StopAsked)
    await route.fulfill({ json: {} })
  })
  await openPractice(page, "/")
  await openAgent(page)
  await say(page, "How is the bot?")
  await expect(page.getByText("I look.")).toBeVisible()
  await page.reload()
  await openAgent(page)
  await expect(page.getByText("I look.")).toHaveCount(1)
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible()
  expect(stops).toEqual([])
  await page.getByRole("button", { name: "Stop" }).click()
  await expect.poll(() => stops.length).toBe(1)
  turn.push({ type: "text", text: "It is well." }, end("I look. It is well."))
  await expect(page.getByText("I look. It is well.")).toHaveCount(1)
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible()
  // A tab without anything of its own shows the newest conversation.
  await page.evaluate(() => sessionStorage.clear())
  await page.reload()
  await openAgent(page)
  await expect(page.getByText("I look. It is well.")).toHaveCount(1)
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
    await expect(figure.getByRole("slider")).toBeVisible()
    await expect(figure).toContainText("RSI, 14 bars")
    await figure.getByText("Show as a table").click()
    await expect(figure.getByRole("table")).toContainText("Band, top")
    await figure.getByText("Show as a table").click()
    expect(await accessibilityProblems(page)).toEqual([])
    await takePicture(page, colorScheme, "chart")
  })

test("has a chart that can be read, zoomed, thinned out and taken along", async ({
  page,
}) => {
  await answers(page, [
    { type: "chart", chart: chart() },
    end("Bitcoin rose, and it is close to its average."),
  ])
  await openPractice(page, "/")
  await openAgent(page)
  await say(page, "Draw Bitcoin")
  const figure = page.getByRole("figure").filter({ hasText: "over 6 hours" })
  const plot = figure.getByRole("slider")
  await expect(plot).toBeVisible()

  // The newest bar first, and then the one before it.
  await plot.focus()
  await page.keyboard.press("ArrowLeft")
  await expect(plot).toHaveAttribute("aria-valuetext", /Bitcoin.*\$9\d,\d{3}/)
  const newest = await plot.getAttribute("aria-valuetext")
  await page.keyboard.press("ArrowLeft")
  await expect(plot).not.toHaveAttribute("aria-valuetext", newest ?? "")
  await expect(figure.locator(".kc-tip")).toContainText("RSI, 14 bars")

  // What is switched off is not read any more.
  const band = figure.getByRole("button", { name: "Band, top" })
  await band.click()
  await expect(band).toHaveAttribute("aria-pressed", "false")
  await plot.focus()
  await page.keyboard.press("ArrowLeft")
  await expect(figure.locator(".kc-tip")).toContainText("RSI, 14 bars")
  await expect(figure.locator(".kc-tip")).not.toContainText("Band, top")

  const reset = figure.getByRole("button", { name: "Show everything" })
  await expect(reset).toBeDisabled()
  await figure.getByRole("button", { name: "Zoom in" }).click()
  await expect(reset).toBeEnabled()
  await reset.click()
  await expect(reset).toBeDisabled()

  for (const [name, file] of [
    ["Download the numbers as CSV", "bitcoin-over-6-hours.csv"],
    ["Download as a PNG picture", "bitcoin-over-6-hours.png"],
  ] as const) {
    const download = page.waitForEvent("download")
    await figure.getByRole("button", { name }).click()
    expect((await download).suggestedFilename()).toBe(file)
  }

  await figure.getByRole("button", { name: "Full screen" }).click()
  const full = page.getByRole("dialog", { name: "Bitcoin over 6 hours" })
  await expect(full.getByRole("slider")).toBeVisible()
  await full.getByRole("button", { name: "Full screen" }).click()
  await expect(full).toHaveCount(0)
  await expect(plot).toBeVisible()
})

test("answers with the model and the effort that were picked below the message", async ({
  page,
}) => {
  await settings(page, credential())
  const asked = await answers(page, [end("One.")], [end("Two.")], [end("3.")])
  await openPractice(page, "/")
  await openAgent(page)
  const model = page.getByLabel("Model", { exact: true })
  const effort = page.getByLabel("Effort", { exact: true })
  await expect(model).toHaveValue("claude-opus-5-6")
  await expect(effort).toHaveValue("medium")
  await say(page, "First")
  await expect(page.getByText("One.")).toBeVisible()
  await model.selectOption("Sonnet 5.6")
  await effort.selectOption("High")
  await say(page, "Second")
  await expect(page.getByText("Two.")).toBeVisible()
  expect(asked[0]).not.toHaveProperty("model")
  expect(asked[1]).toMatchObject({
    model: "claude-sonnet-5-6",
    effort: "high",
  })
  // It belongs to the conversation: it is there after a reload, and gone with a new one.
  await page.reload()
  await openAgent(page)
  await expect(model).toHaveValue("claude-sonnet-5-6")
  await page.getByRole("button", { name: "Start a new conversation" }).click()
  await expect(model).toHaveValue("claude-opus-5-6")
  await expect(effort).toHaveValue("medium")
})

test("has one model and nothing to pick with another provider", async ({
  page,
}) => {
  await settings(page, ROUTER, credential())
  await openPractice(page, "/")
  await openAgent(page)
  await expect(page.getByText("maker/one, medium effort")).toBeVisible()
  await expect(page.getByRole("combobox")).toHaveCount(0)
})

test("leads to its settings while it has no key", async ({
  page,
  problems,
}) => {
  // This server has none, so nothing is made up here. Its answer about the chat is so short that
  // Chrome may call the request cancelled after the page has read it to its end, above all on a
  // busy machine. That it reads to the end is in lib/agent/link.test.ts.
  const isChat = (request: Request) =>
    new URL(request.url()).pathname === "/api/agent/chat"
  // Leaving the page before the answer is there would cancel it too.
  const answered = Promise.race([
    page.waitForEvent("requestfinished", isChat),
    page.waitForEvent("requestfailed", isChat),
  ])
  await openPractice(page, "/")
  await openAgent(page)
  await expect(
    page.getByText("needs the key of a model provider")
  ).toBeVisible()
  const request = await answered
  expect((await request.response())?.status()).toBe(200)
  const cancelled = problems.indexOf(
    `request failed: ${request.url()} net::ERR_ABORTED`
  )
  if (cancelled >= 0) problems.splice(cancelled, 1)
  await page.getByRole("link", { name: "Open its settings" }).click()
  await page.waitForURL("**/settings/agent")
  await expect(page.getByLabel("API key", { exact: true })).toBeVisible()
})

test("takes a key, tries it at once and does not show it again", async ({
  page,
}) => {
  const asked = await settings(page)
  await page.goto("/settings/agent?practice")
  const key = page.getByLabel("API key", { exact: true })
  const save = page.getByRole("button", { name: "Save" })
  await expect(save).toBeDisabled()
  await expect(key).toHaveAttribute("type", "password")
  await key.fill("made-up-key-0123456789")
  await page.getByLabel("Effort", { exact: true }).selectOption("High")
  await save.click()
  await expect(page.getByText("Saved. It works.")).toBeVisible()
  expect(asked).toEqual([
    {
      kind: "save",
      id: null,
      name: "",
      provider: "anthropic",
      api: "anthropic",
      endpoint: "",
      model: "newest:opus",
      effort: "high",
      key: "made-up-key-0123456789",
      place: "first",
    },
    { kind: "test", id: "new-1" },
  ])
  await expect(key).toHaveCount(0)
  await page.getByRole("button", { name: "Edit Anthropic" }).click()
  await expect(key).toHaveValue("")
  await expect(page.getByText("A key is saved since")).toBeVisible()
  await page.getByRole("button", { name: "Cancel" }).click()
  await page.getByRole("button", { name: "Remove Anthropic" }).click()
  await expect(page.getByText("Removed the key.")).toBeVisible()
  expect(asked.at(-1)).toEqual({ kind: "remove", id: "new-1" })
})

test("keeps several keys in the order in which they are used, each with its own model and effort", async ({
  page,
}) => {
  const asked = await settings(page, ROUTER)
  await page.goto("/settings/agent?practice")
  const rows = page
    .getByRole("region", { name: "Keys and models" })
    .locator("li")
  await expect(rows).toHaveCount(1)
  await page.getByRole("button", { name: "Add a key" }).click()
  await page.getByLabel("Name", { exact: true }).fill("Credit of January")
  await page
    .getByLabel("API key", { exact: true })
    .fill("made-up-key-0123456789")
  await expect(page.getByLabel("When it is used", { exact: true })).toHaveValue(
    "first"
  )
  await page.getByRole("button", { name: "Save" }).click()
  await expect(page.getByText("Saved. It works.")).toBeVisible()
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText("Credit of January")
  await expect(rows.nth(0)).toContainText("Used first")
  await expect(rows.nth(0)).toContainText(
    "Anthropic, Newest Opus, now Claude Opus 5.6, medium effort"
  )
  await expect(rows.nth(1)).toContainText("maker/one, medium effort")

  // The effort of the second one is changed without its key.
  await page.getByRole("button", { name: "Edit OpenRouter" }).click()
  await page.getByLabel("Effort", { exact: true }).selectOption("Low")
  await page.getByRole("button", { name: "Save" }).click()
  await expect(rows.nth(1)).toContainText("maker/one, low effort")
  expect(asked.at(-2)).toMatchObject({ kind: "save", id: "b", effort: "low" })
  expect(asked.at(-2)).not.toHaveProperty("key")

  await page.getByRole("button", { name: "Move OpenRouter up" }).click()
  await expect(rows.nth(0)).toContainText("OpenRouter")
  await expect(rows.nth(0)).toContainText("Used first")
  expect(asked.at(-1)).toEqual({ kind: "order", ids: ["b", "new-1"] })
  await expect(
    page.getByRole("button", { name: "Move OpenRouter up" })
  ).toBeDisabled()
})

test("says when a provider refused a key, and what it said", async ({
  page,
}) => {
  const text = "Your credit balance is too low."
  await settings(
    page,
    credential({ refused: { ts: Date.UTC(2027, 0, 1, 12), text } }),
    ROUTER
  )
  await page.goto("/settings/agent?practice")
  await expect(page.getByText("Refused on")).toContainText(text)
})

test("takes any other provider with its address, its model and its effort", async ({
  page,
}) => {
  const asked = await settings(page)
  await page.goto("/settings/agent?practice")
  await page.getByRole("radio", { name: "Another provider" }).check()
  await page
    .getByLabel("Endpoint", { exact: true })
    .fill("https://api.example.com/v1")
  await page.getByLabel("API", { exact: true }).selectOption("Anthropic")
  await page
    .getByLabel("API key", { exact: true })
    .fill("made-up-key-0123456789")
  await page.getByLabel("Model", { exact: true }).fill("maker-large")
  await page.getByRole("button", { name: "Save" }).click()
  await expect(page.getByText("Saved. It works.")).toBeVisible()
  expect(asked[0]).toEqual({
    kind: "save",
    id: null,
    name: "",
    provider: "other",
    api: "anthropic",
    endpoint: "https://api.example.com/v1",
    model: "maker-large",
    effort: null,
    key: "made-up-key-0123456789",
    place: "first",
  })
})

for (const colorScheme of SCHEMES)
  test(`can be read by everybody, with its settings, ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme })
    await settings(page, credential({ name: "Credit of January" }), {
      ...ROUTER,
      refused: { ts: Date.UTC(2027, 0, 1), text: "No credit." },
    })
    // The answer waits until the spinner was looked at.
    const turn: TurnSent[] = []
    await answers(page, turn)
    const answer = (): void => void turn.push(end("Both are up."))
    const picture = (name: string) => takePicture(page, colorScheme, name)
    await openPractice(page, "/")
    const button = page.getByRole("button", {
      name: "K Agent",
      exact: true,
    })
    const mark = await button.locator("svg:visible").boundingBox()
    const isPhone = (page.viewportSize()?.width ?? 0) < 640
    expect(mark?.height).toBeCloseTo(isPhone ? 20 : 16, 0)
    expect(mark?.width).toBeCloseTo(isPhone ? 20 : 16, 0)
    await button.click()
    const panel = page.getByRole("dialog", { name: "K Agent", exact: true })
    await expect(panel.getByRole("heading", { name: "K Agent" })).toBeVisible()
    await expect(panel).not.toHaveAttribute("aria-describedby")
    await expect(panel).not.toContainText("It can look at everything")
    await picture("empty")
    await say(page, "How are both bots doing today?")
    await expect(page.getByText("Thinking")).toBeVisible()
    expect(await accessibilityProblems(page)).toEqual([])
    await picture("thinking")
    answer()
    await expect(page.getByText("Both are up.")).toBeVisible()
    await page.goto("/settings/agent?practice")
    await expect(page.getByText("Used first")).toBeVisible()
    expect(await accessibilityProblems(page)).toEqual([])
    await picture("settings")
    await page.getByRole("button", { name: "Add a key" }).click()
    await page.getByRole("radio", { name: "Another provider" }).check()
    await expect(page.getByLabel("Endpoint", { exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Save" })).toBeDisabled()
    expect(await accessibilityProblems(page)).toEqual([])
    await picture("other-provider")
  })
