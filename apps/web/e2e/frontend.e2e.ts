import { expect } from "@playwright/test"
import type { BrowserContext, Page } from "@playwright/test"

import {
  addressOf,
  ALONE_PORT,
  FRONTEND_PORT,
  LOCKED_PORT,
  MADE_UP_KEY,
  MADE_UP_TOKEN,
} from "./servers"
import { seen, showKey, watched as test, wordsOf } from "./support"

/**
 * A frontend (`BACKEND_URL`): a build that has no database, no store and no samples, in
 * front of the locked server, which has the samples. What it shows can only come from
 * there. Every page is held against the same page of the backend itself, which is the
 * single deployment of today. Two ports of one machine share their cookies, so one
 * sign-in counts at both.
 */
const FRONTEND = addressOf(FRONTEND_PORT)
const BACKEND = addressOf(LOCKED_PORT)
const NO_ANSWER = "ktrader's server does not answer"

test.use({ baseURL: FRONTEND })

const signIn = async (context: BrowserContext): Promise<void> => {
  const answer = await context.request.post("/api/session", {
    data: { key: MADE_UP_KEY },
  })
  expect(answer.status()).toBe(200)
}

const useSample = (context: BrowserContext, value: string): Promise<void> =>
  context.addCookies([{ name: "ktrader-sample", value, url: FRONTEND }])

async function openAt(page: Page, site: string, path: string): Promise<string> {
  await page.goto(site + path)
  await expect(
    seen(page.getByRole("main"))
      .getByRole("status")
      .filter({
        hasText: /Loading/,
      })
  ).toHaveCount(0)
  return wordsOf(page)
}

test("signing in at the frontend opens it, and signing out shuts it", async ({
  page,
}) => {
  await page.goto("/journal")
  expect(page.url()).toBe(`${FRONTEND}/sign-in?next=%2Fjournal`)
  const field = page.getByLabel("Access key", { exact: true })
  await showKey(page)
  await field.fill("not-the-key-but-long-enough-to-be-one-0123456789")
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("That is not the access key.")).toBeVisible()
  await field.fill(MADE_UP_KEY)
  await page.getByRole("button", { name: "Sign in" }).click()
  await page.waitForURL(`${FRONTEND}/journal`)
  await expect(
    seen(page.getByRole("button", { name: "Mac Anderson, account menu" }))
  ).toBeVisible()

  const out = await page.request.post("/api/session/sign-out", {
    maxRedirects: 0,
  })
  expect(out.status()).toBe(303)
  expect(out.headers().location).toBe("/sign-in")
  expect((await page.request.get("/api/bot")).status()).toBe(401)
  await page.goto("/journal")
  expect(page.url()).toBe(`${FRONTEND}/sign-in?next=%2Fjournal`)
})

/** The sample that is read, and the pages that show something of it. Null: the backend's own store, which is empty. */
const SHOWN: [sample: string | null, paths: string[]][] = [
  [
    "sealed",
    ["/journal", "/journal?show=calls", "/journal?show=all", "/lab/odds"],
  ],
  ["failed", ["/journal", "/lab/odds"]],
  [
    "bot-trading",
    ["/", "/markets", "/markets/btc-updown-15?practice", "/strategies"],
  ],
  ["bot-running", ["/bot?side=paper", "/bot", "/bots"]],
  ["bot-strategies", ["/strategies", "/strategies/learned-odds@2"]],
  [
    null,
    [
      "/",
      "/bot",
      "/bots",
      "/shepherd",
      "/news",
      "/journal",
      "/lab",
      "/lab/changes",
      "/lab/experiments",
      "/lab/search",
      "/lab/strategies",
      "/lab/strategies/learned-odds",
      "/lab/bench",
      "/lab/gaps",
      "/lab/odds",
      "/backtest",
      "/flow?practice",
      "/settings/profile",
      "/settings/agent",
    ],
  ],
]

for (const [sample, paths] of SHOWN)
  for (const path of paths)
    test(`${path} says what the backend's own page says, ${sample ?? "without records"}`, async ({
      page,
      context,
    }) => {
      await signIn(context)
      if (sample !== null) await useSample(context, sample)
      const own = await context.newPage()
      // The live prices of the practice market move, so only the rest is compared.
      const still = (words: string): string =>
        path.includes("practice")
          ? words.replace(/[\d.,:%$¢+−-]+/g, "#")
          : words
      await expect(async () => {
        await openAt(own, BACKEND, path)
        await openAt(page, FRONTEND, path)
        // What was streamed in shows a moment after the page has loaded.
        await expect(async () => {
          const there = await wordsOf(own)
          const here = await wordsOf(page)
          expect(here).not.toContain(NO_ANSWER)
          expect(here.length).toBeGreaterThan(40)
          expect(still(here)).toBe(still(there))
        }).toPass({ timeout: 5_000 })
      }).toPass({ timeout: 45_000 })
      if (sample !== null)
        await expect(seen(page.locator("[data-sample-note]"))).toBeVisible()
    })

test("an answer under /api comes from the backend, and nothing on the way may keep it", async ({
  context,
}) => {
  await signIn(context)
  await useSample(context, "bot-running")
  for (const path of [
    "/api/bot?side=paper",
    "/api/bot/accounts",
    "/api/bot/activity?side=paper",
    "/api/bot/history?side=paper",
    "/api/bots",
    "/api/trading",
    "/api/strategies/results?bot=paper",
    "/api/backtest",
    "/api/capabilities",
    "/api/agent/settings",
    "/api/settings",
    "/api/session",
    "/api/recorder/health",
    "/api/jobs/health",
    "/api/pages/account?asked=null",
    "/api/pages/nothing-here",
  ]) {
    const here = await context.request.get(path)
    const there = await context.request.get(BACKEND + path)
    expect(here.status(), path).toBe(there.status())
    expect(here.headers()["cache-control"], path).toContain("no-store")
  }
  // This one can only be the backend's: the frontend reads no samples.
  const bot = await context.request.get("/api/bot?side=paper")
  expect(await bot.json()).toMatchObject({ sample: "bot-running" })
  const wrong = await context.request.get(
    '/api/pages/journal?asked={"show":"everything","before":null}'
  )
  expect(wrong.status()).toBe(400)
})

test("a stranger gets nothing, and no job can be started", async ({
  request,
}) => {
  for (const path of ["/api/bot", "/api/stream", "/api/pages/account"]) {
    const answer = await request.get(path)
    expect(answer.status(), path).toBe(401)
    expect(await answer.json()).toMatchObject({ reason: "signed_out" })
  }
  for (const job of ["minute", "news", "history"]) {
    const answer = await request.get(`/api/cron/${job}`, {
      headers: { authorization: "Bearer whatever-the-secret-is" },
    })
    expect(answer.status(), job).toBe(404)
    expect(await answer.json()).toMatchObject({ reason: "no_jobs" })
  }
})

test("a program signs in with the token that only the backend knows", async ({
  request,
}) => {
  const list = (token: string) =>
    request.get("/api/capabilities", {
      headers: { authorization: `Bearer ${token}` },
    })
  expect((await list(MADE_UP_TOKEN)).status()).toBe(200)
  expect((await list(`${MADE_UP_TOKEN}-not`)).status()).toBe(401)
  // It opens the capabilities and nothing else.
  const bot = await request.get("/api/bot", {
    headers: { authorization: `Bearer ${MADE_UP_TOKEN}` },
  })
  expect(bot.status()).toBe(401)
})

test("the live prices arrive as they are sent, and end in a way that the page goes on from", async ({
  page,
  context,
}) => {
  await signIn(context)
  await page.goto("/settings/profile")
  // The page's own reader opens the next stream after "bye" or a break: `worker/stream.test.ts`.
  const { first, all, tookMs } = await page.evaluate(async () => {
    const began = performance.now()
    const answer = await fetch("/api/stream?seconds=5")
    const reader = answer.body?.getReader()
    const decoder = new TextDecoder()
    let first: number | null = null
    let all = answer.headers.get("content-type") ?? ""
    for (;;) {
      const next = await reader?.read()
      if (!next || next.done) break
      first ??= performance.now() - began
      all += decoder.decode(next.value, { stream: true })
    }
    return { first, all, tookMs: performance.now() - began }
  })
  expect(all).toContain("text/event-stream")
  expect(all).toContain("retry: 1000")
  expect(all).toContain("event: bye")
  // Not held back until the stream was over.
  expect(first).toBeLessThan(tookMs / 2)
})

test("without its backend every page says so, and the menu stays", async ({
  page,
  context,
}) => {
  await signIn(context)
  for (const path of [
    "/",
    "/markets",
    "/strategies",
    "/strategies/learned-odds@2",
    "/bot",
    "/bots",
    "/shepherd",
    "/journal",
    "/lab",
    "/lab/changes",
    "/lab/experiments",
    "/lab/experiments/sample-early-exit",
    "/lab/strategies",
    "/lab/strategies/learned-odds",
    "/lab/bench",
    "/lab/gaps",
    "/lab/odds",
    "/backtest",
    "/settings/profile",
  ]) {
    await openAt(page, addressOf(ALONE_PORT), path)
    await expect
      .poll(() => wordsOf(page), { message: path })
      .toContain(NO_ANSWER)
  }
  // The settings have no menu on a phone.
  await openAt(page, addressOf(ALONE_PORT), "/bot")
  await expect(
    seen(page.getByRole("button", { name: "Account, account menu" })).first()
  ).toBeAttached()
  await openAt(page, addressOf(ALONE_PORT), "/news")
  await expect
    .poll(() => wordsOf(page))
    .toMatch(/could not be read|does not answer/)
})
