import { expect } from "@playwright/test"
import type { Page } from "@playwright/test"

import {
  addressOf,
  BARE_PORT,
  LOCKED_PORT,
  MADE_UP_KEY,
  NO_KEY_PORT,
  PORT,
} from "./servers"
import {
  accessibilityProblems,
  SCHEMES,
  seen,
  watched as test,
} from "./support"

/**
 * The owner lock, in a real browser. The same build runs four times: with a
 * made-up access key, as on Vercel without a key, with nothing set at all, and
 * with `OWNER_LOCK=off`. The key opens nothing outside this test. A page
 * that is opened signed in and without `?practice` asks Kalshi's public API
 * through the server, and no test depends on what it says.
 *
 * These tests expect answers of 401, so they do not use the shared `test`
 * that fails on every refused request. A script that throws still fails them, and so does
 * whatever the content policy stops.
 */
const SCREENS = "test-results/screens"
const SESSION = "ktrader-owner"
const WRONG_KEY =
  "That is not the access key. Check it for a missing or extra character, then try again."

const field = (page: Page) => page.getByLabel("Access key", { exact: true })
/** The field that everybody sees first. `e2e/mail-sign-in.e2e.ts` has the rest of that way in. */
const mailField = (page: Page) =>
  page.getByLabel("Email address", { exact: true })
const signInButton = (page: Page) =>
  page.getByRole("button", { name: "Sign in" })
/** The menu with the owner's name, at the end of the status bar. */
const userMenu = (page: Page) =>
  seen(page.getByRole("button", { name: "Mac Anderson, account menu" }))
const signOutItem = (page: Page) =>
  page.getByRole("menuitem", { name: "Sign out" })

/** Opens the menu. A click before the page's scripts have started does nothing, so it tries again. */
async function openUserMenu(page: Page): Promise<void> {
  const settings = page.getByRole("menuitem", { name: "Settings" })
  await expect(async () => {
    if (!(await settings.isVisible())) await userMenu(page).click()
    await expect(settings).toBeVisible({ timeout: 2_000 })
  }).toPass()
}

/** Goes from the field for an address to the one for the key. A click before the scripts have started does nothing. */
async function showKey(page: Page): Promise<void> {
  const way = page.getByRole("button", { name: "Use the access key" })
  await expect(field(page).or(mailField(page))).toBeVisible()
  await expect(async () => {
    if (!(await field(page).isVisible())) await way.click({ timeout: 2_000 })
    await expect(field(page)).toBeVisible({ timeout: 2_000 })
  }).toPass()
}

async function signIn(page: Page, key = MADE_UP_KEY): Promise<void> {
  await showKey(page)
  await field(page).fill(key)
  await signInButton(page).click()
}

/** The path and query the page is at. */
const where = (page: Page): string => {
  const { pathname, search } = new URL(page.url())
  return pathname + search
}

test.beforeEach(({ page }) => {
  page.on("pageerror", (error) => {
    throw new Error(`A script threw: ${error.message}`)
  })
})

test.describe("locked with a key", () => {
  test.use({ baseURL: addressOf(LOCKED_PORT) })

  test("a page leads to the sign-in page, and the right key leads back to it", async ({
    page,
  }) => {
    await page.goto("/bot")
    expect(where(page)).toBe("/sign-in?next=%2Fbot")
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
    await expect(page).toHaveTitle(/Sign in/)
    // Nothing of the app is around the form: no navigation, no prices, no way in.
    await expect(page.getByRole("navigation")).toHaveCount(0)
    await expect(page.getByRole("banner")).toHaveCount(0)
    await expect(page.getByRole("link")).toHaveCount(0)
    await expect(userMenu(page)).toHaveCount(0)
    await showKey(page)
    await expect(field(page)).toHaveAttribute("type", "password")

    await signIn(page)
    await page.waitForURL("**/bot")
    await expect(
      seen(page.getByRole("main")).getByRole("heading", {
        name: "Real money",
        exact: true,
      })
    ).toBeVisible()
    await expect(userMenu(page)).toBeVisible()

    // The session is a cookie that no script can read, and it is not the key.
    const cookies = await page.context().cookies()
    const session = cookies.find((cookie) => cookie.name === SESSION)
    expect(session).toMatchObject({
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
    })
    expect(session?.value).toMatch(/^v1\.\d+\.[0-9a-f]{64}$/)
    const days = ((session?.expires ?? 0) * 1000 - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(29)
    expect(days).toBeLessThanOrEqual(30)
    expect(await page.evaluate(() => document.cookie)).not.toContain(SESSION)
    expect(JSON.stringify(cookies)).not.toContain(MADE_UP_KEY)
    expect(await page.content()).not.toContain(MADE_UP_KEY)
  })

  test("every page leads to the sign-in page", async ({ page }) => {
    for (const path of [
      "/",
      "/levels",
      "/flow",
      "/markets",
      "/markets/btc-updown-15",
      "/markets/btc-above-60",
      "/backtest",
      "/news",
      "/journal",
      "/lab",
      "/lab/changes",
      "/lab/experiments",
      "/lab/experiments/sample-early-exit",
      "/lab/strategies",
      "/lab/strategies/learned-odds",
      "/lab/gaps",
      "/lab/odds",
      "/shepherd",
      "/strategies",
      "/kit",
      "/kit/up-down",
      "/settings",
      "/settings/alerts",
      "/a-page-nobody-wrote",
    ]) {
      await page.goto(path)
      expect(where(page), path).toBe(
        path === "/" ? "/sign-in" : `/sign-in?next=${encodeURIComponent(path)}`
      )
      await expect(mailField(page)).toBeVisible()
    }
  })

  test("a wrong key is refused, with what to do, and opens nothing", async ({
    page,
  }) => {
    await page.goto("/journal")
    await signIn(page, "not-the-key-but-long-enough-to-be-one-0123456789")
    await expect(page.getByText(WRONG_KEY)).toBeVisible()
    expect(where(page)).toBe("/sign-in?next=%2Fjournal")
    // The field says that it is wrong, reads the reason out, and is ready for another try.
    await expect(field(page)).toHaveAttribute("aria-invalid", "true")
    await expect(field(page)).toHaveAccessibleDescription(WRONG_KEY)
    await expect(field(page)).toBeFocused()
    await expect(signInButton(page)).toBeEnabled()
    expect(
      (await page.context().cookies()).filter(({ name }) => name === SESSION)
    ).toEqual([])
    expect((await page.request.get("/api/bot")).status()).toBe(401)

    // An empty field never leaves the browser.
    await field(page).fill("   ")
    await signInButton(page).click()
    await expect(page.getByText("Type the access key first.")).toBeVisible()

    // And the right key still works afterwards.
    await signIn(page)
    await page.waitForURL("**/journal")
    await expect(userMenu(page)).toBeVisible()
  })

  test("signing in never leads to another site", async ({ page }) => {
    await page.goto("/sign-in?next=https%3A%2F%2Fexample.com%2Fbot")
    await signIn(page)
    await page.waitForURL(addressOf(LOCKED_PORT) + "/")
    await page.goto("/sign-in?next=%2F%2Fexample.com")
    // Signed in already: the sign-in page leads on, and not to where it was told.
    expect(page.url()).toBe(addressOf(LOCKED_PORT) + "/")
    await page.goto("/sign-in?next=%2Fflow")
    expect(where(page)).toBe("/flow")
  })

  test("an address under /api answers 401 without the cookie", async ({
    request,
  }) => {
    for (const path of [
      "/api/bot",
      "/api/bot/history",
      "/api/bot/activity",
      "/api/bot/report",
      "/api/bot/watch",
      "/api/backtest",
      "/api/backtest/shards/set/part",
      "/api/kalshi/check",
      "/api/recorder/health",
      "/api/start",
      "/api/stream",
      "/api/session",
      "/api/settings",
      "/api/nothing-here",
    ]) {
      const response = await request.get(path, { maxRedirects: 0 })
      expect(response.status(), path).toBe(401)
      expect(response.headers()["cache-control"], path).toBe("no-store")
      expect(await response.json(), path).toEqual({
        reason: "signed_out",
        error:
          "You are signed out. Sign in again, then repeat what you were doing.",
      })
    }
    // A command for the bot, from a terminal and from what claims to be the page.
    const senders: Record<string, string>[] = [
      {},
      { origin: addressOf(LOCKED_PORT) },
      { "sec-fetch-site": "same-origin" },
    ]
    for (const headers of senders) {
      const response = await request.post("/api/bot/commands", {
        data: { kind: "stop" },
        headers,
      })
      expect(response.status()).toBe(401)
      expect(await response.json()).toMatchObject({ reason: "signed_out" })
    }
    // A cookie that this deployment did not sign is no session.
    const forged = await request.get("/api/bot", {
      headers: {
        cookie: `${SESSION}=v1.${Date.now() + 86_400_000}.${"0".repeat(64)}`,
      },
    })
    expect(forged.status()).toBe(401)
    // The scheduled jobs keep their own check and are not behind the session.
    const job = await request.get("/api/cron/news")
    expect(await job.text()).not.toContain("signed_out")
    expect([401, 503]).toContain(job.status())
  })

  test("the files a browser asks for before signing in are there", async ({
    request,
  }) => {
    for (const path of [
      "/favicon.ico",
      "/icon.svg",
      "/apple-icon.png",
      "/manifest.webmanifest",
      "/icon-192.png",
      "/opengraph-image.png",
      "/sw.js",
      "/offline.html",
      "/splash/1170x2532.png",
    ])
      expect((await request.get(path)).status(), path).toBe(200)
  })

  test("a session opens the addresses under /api, and signing out shuts them", async ({
    page,
  }) => {
    await page.goto("/")
    await signIn(page)
    await page.waitForURL(addressOf(LOCKED_PORT) + "/")
    expect((await page.request.get("/api/bot")).status()).not.toBe(401)
    const stands = await page.request.get("/api/session")
    expect(stands.status()).toBe(200)
    expect(await stands.json()).toEqual({ lock: "locked" })

    await openUserMenu(page)
    await signOutItem(page).click()
    await page.waitForURL("**/sign-in")
    await expect(mailField(page)).toBeVisible()
    expect(
      (await page.context().cookies()).filter(({ name }) => name === SESSION)
    ).toEqual([])
    expect((await page.request.get("/api/bot")).status()).toBe(401)
    await page.goto("/bot")
    expect(where(page)).toBe("/sign-in?next=%2Fbot")
    // Going back does not show the page that was left.
    await page.goBack()
    await expect(userMenu(page)).toHaveCount(0)
  })

  test("the settings have the way out too", async ({ page }) => {
    await page.goto("/settings/profile")
    await signIn(page)
    await page.waitForURL("**/settings/profile")
    await expect(page.getByText("Loading settings")).toHaveCount(0)
    // On a phone the menu is at the foot of the list.
    const list = page.getByRole("button", { name: "All settings" })
    if (await list.isVisible()) await list.click()
    await openUserMenu(page)
    await signOutItem(page).click()
    await page.waitForURL("**/sign-in")
    expect((await page.request.get("/api/settings")).status()).toBe(401)
  })

  test("a page goes to the sign-in page when the server refuses what it asks for", async ({
    page,
    context,
  }) => {
    await context.addCookies([
      {
        name: "ktrader-sample",
        value: "bot-running",
        url: addressOf(LOCKED_PORT),
      },
    ])
    // Practice mode asks the server for no prices, so only the Bot page's own reading can find out.
    await page.goto("/bot?practice=1")
    await signIn(page)
    await page.waitForURL("**/bot?practice=1")
    // The page has read the bot once.
    await expect(
      seen(page.getByRole("main")).getByRole("region", { name: "Bot status" })
    ).toBeVisible()
    // The session ends: it ran out, or the owner signed out in another tab.
    await context.clearCookies({ name: SESSION })
    // The page reads the bot again every few seconds. The next reading is refused.
    await page.waitForURL("**/sign-in?next=%2Fbot%3Fpractice%3D1")
    await expect(mailField(page)).toBeVisible()
    // Signing in again leads back to where the owner was.
    await signIn(page)
    await page.waitForURL("**/bot?practice=1")
  })

  test("a page goes to the sign-in page when its live prices stop because the session ended", async ({
    page,
    context,
  }) => {
    // Signed in without a page: the sign-in page asks for prices too, and is refused.
    const signedIn = await page.request.post("/api/session", {
      data: { key: MADE_UP_KEY },
    })
    expect(signedIn.ok()).toBe(true)
    // The test holds the stream of prices, so that it can break the stream and nothing else.
    let breakStream = (): void => undefined
    const isBroken = new Promise<void>((resolve) => {
      breakStream = resolve
    })
    await context.route("**/api/stream", async (route) => {
      await isBroken
      await route.abort("connectionreset")
    })
    // Whatever else the page asks for first is answered while the session lasts.
    const firstAnswers = Promise.all(
      ["start", "settings"].map((name) =>
        page.waitForResponse(`**/api/${name}`)
      )
    )
    const stream = page.waitForRequest("**/api/stream")
    await page.goto("/flow")
    await expect(userMenu(page)).toBeVisible()
    for (const answer of await firstAnswers)
      expect(answer.status(), answer.url()).not.toBe(401)
    await stream
    // The session ends, and then the stream breaks.
    await context.clearCookies({ name: SESSION })
    const why = page.waitForResponse("**/api/session")
    breakStream()
    // The page asks why, is refused, and leaves.
    expect((await why).status()).toBe(401)
    await page.waitForURL("**/sign-in?next=%2Fflow", { timeout: 45_000 })
    await expect(mailField(page)).toBeVisible()
  })

  test("a page goes to the sign-in page when the network comes back after the session ended", async ({
    page,
    context,
  }) => {
    await page.goto("/flow")
    await signIn(page)
    await page.waitForURL("**/flow")
    await expect(userMenu(page)).toBeVisible()
    // The network goes first: a page that is refused before that would leave with no network to load the next one.
    await context.setOffline(true)
    await context.clearCookies({ name: SESSION })
    await context.setOffline(false)
    // Several parts of the page ask again and are refused. The page leaves once.
    await page.waitForURL("**/sign-in?next=%2Fflow", { timeout: 45_000 })
    await expect(mailField(page)).toBeVisible()
  })

  for (const scheme of SCHEMES)
    test(`the sign-in page is accessible and fits the screen, ${scheme}`, async ({
      page,
    }, info) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.goto("/bot")
      await expect(mailField(page)).toBeVisible()
      expect(await accessibilityProblems(page)).toEqual([])
      await showKey(page)
      expect(await accessibilityProblems(page)).toEqual([])
      await signIn(page, "a-wrong-key-to-see-the-error-with-0123456789")
      await expect(page.getByText(WRONG_KEY)).toBeVisible()
      expect(await accessibilityProblems(page)).toEqual([])
      // Nothing is wider than the screen.
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth
        )
      ).toBe(true)
      await page.screenshot({
        path: `${SCREENS}/sign-in-${info.project.name}-${scheme}.png`,
      })
      // The button is big enough for a thumb.
      const box = await signInButton(page).boundingBox()
      expect(box?.height).toBeGreaterThanOrEqual(44)

      await signIn(page)
      await page.waitForURL("**/bot")
      await expect(userMenu(page)).toBeVisible()
      expect(await accessibilityProblems(page)).toEqual([])
      await page.screenshot({
        path: `${SCREENS}/signed-in-${info.project.name}-${scheme}.png`,
      })
    })

  test("the sign-in page works from the keyboard alone", async ({ page }) => {
    await page.goto("/flow")
    // The page can still show its loading mark once it has loaded, and then Tab finds nothing to go to.
    await expect(mailField(page)).toBeVisible()
    await page.keyboard.press("Tab")
    await expect(mailField(page)).toBeFocused()
    // Past "Continue" to the other way in.
    await page.keyboard.press("Tab")
    await page.keyboard.press("Tab")
    await page.keyboard.press("Enter")
    await expect(field(page)).toBeVisible()
    await page.keyboard.press("Shift+Tab")
    await page.keyboard.press("Shift+Tab")
    await expect(field(page)).toBeFocused()
    await page.keyboard.type(MADE_UP_KEY)
    await page.keyboard.press("Enter")
    await page.waitForURL("**/flow")
  })
})

test.describe("locked, in a browser without JavaScript", () => {
  test.use({ baseURL: addressOf(LOCKED_PORT), javaScriptEnabled: false })

  test("there is still a way out", async ({ page }) => {
    // The sign-in form needs scripts, so the session is made directly.
    const response = await page.request.post("/api/session", {
      data: { key: MADE_UP_KEY },
    })
    expect(response.ok()).toBe(true)
    await page.goto("/flow")
    await page.getByRole("button", { name: "Sign out" }).click()
    await page.waitForURL("**/sign-in")
    expect((await page.request.get("/api/bot")).status()).toBe(401)
  })
})

test.describe("locked, and nobody can sign in", () => {
  test.use({ baseURL: addressOf(NO_KEY_PORT) })

  test("every page says that the app is locked and which setting to add", async ({
    page,
  }, info) => {
    for (const path of ["/", "/bot", "/journal", "/kit"]) {
      await page.goto(path)
      expect(new URL(page.url()).pathname, path).toBe("/sign-in")
      await expect(
        page.getByRole("heading", { name: "ktrader is locked" })
      ).toBeVisible()
      const main = page.getByRole("main")
      await expect(main).toContainText(
        "Nobody can sign in yet, because this deployment has no access key."
      )
      await expect(main).toContainText(
        "Set OWNER_ACCESS_KEY to a secret of at least 32 characters in the project's environment variables on Vercel, then deploy again."
      )
      await expect(main).not.toContainText("OWNER_LOCK")
      // There is nothing to type a key into, and nothing of the app.
      await expect(page.getByRole("textbox")).toHaveCount(0)
      await expect(field(page)).toHaveCount(0)
      await expect(page.getByRole("button")).toHaveCount(0)
      await expect(page.getByRole("navigation")).toHaveCount(0)
    }
    expect(await accessibilityProblems(page)).toEqual([])
    await page.screenshot({
      path: `${SCREENS}/locked-${info.project.name}.png`,
    })
  })

  test("no address under /api answers, and no key signs in", async ({
    request,
  }) => {
    for (const path of [
      "/api/bot",
      "/api/stream",
      "/api/start",
      "/api/session",
    ]) {
      const response = await request.get(path)
      expect(response.status(), path).toBe(401)
      const answer = (await response.json()) as {
        reason: string
        error: string
      }
      expect(answer.reason, path).toBe("locked")
      expect(answer.error, path).toContain("OWNER_ACCESS_KEY")
    }
    for (const key of [MADE_UP_KEY, "", "undefined"]) {
      const response = await request.post("/api/session", { data: { key } })
      expect(response.status()).toBe(401)
      expect(response.headers()["set-cookie"]).toBeUndefined()
      expect(await response.json()).toMatchObject({ reason: "locked" })
    }
    // A session that the made-up key signed elsewhere opens nothing here.
    const elsewhere = await request.post(
      `${addressOf(LOCKED_PORT)}/api/session`,
      { data: { key: MADE_UP_KEY } }
    )
    const cookie = (elsewhere.headers()["set-cookie"] ?? "").split(";")[0] ?? ""
    expect(cookie).toContain(`${SESSION}=v1.`)
    expect(
      (await request.get("/api/bot", { headers: { cookie } })).status()
    ).toBe(401)
  })
})

test.describe("a production build with no key, not on Vercel", () => {
  test.use({ baseURL: addressOf(BARE_PORT) })

  test("every page says that the app is locked, and to set the key and restart", async ({
    page,
  }, info) => {
    for (const path of ["/", "/bot", "/journal", "/kit"]) {
      await page.goto(path)
      expect(new URL(page.url()).pathname, path).toBe("/sign-in")
      await expect(
        page.getByRole("heading", { name: "ktrader is locked" })
      ).toBeVisible()
      const main = page.getByRole("main")
      await expect(main).toContainText(
        "Nobody can sign in yet, because this server has no access key."
      )
      await expect(main).toContainText(
        "Set OWNER_ACCESS_KEY to a secret of at least 32 characters in the server's environment, then restart the server."
      )
      // Nothing about Vercel here, and nothing about the switch that takes the lock off.
      await expect(main).not.toContainText("Vercel")
      await expect(main).not.toContainText("OWNER_LOCK")
      await expect(page.getByRole("textbox")).toHaveCount(0)
      await expect(page.getByRole("button")).toHaveCount(0)
      await expect(page.getByRole("navigation")).toHaveCount(0)
    }
    expect(await accessibilityProblems(page)).toEqual([])
    await page.screenshot({
      path: `${SCREENS}/locked-elsewhere-${info.project.name}.png`,
    })
  })

  test("no address under /api answers, and no key signs in", async ({
    request,
  }) => {
    for (const path of [
      "/api/bot",
      "/api/stream",
      "/api/start",
      "/api/session",
      "/api/recorder/health",
    ]) {
      const response = await request.get(path)
      expect(response.status(), path).toBe(401)
      expect(await response.json(), path).toEqual({
        reason: "locked",
        error:
          "ktrader is locked and nobody can sign in, because it has no access key. Set OWNER_ACCESS_KEY to a secret of at least 32 characters in the server's environment, then restart the server.",
      })
    }
    const command = await request.post("/api/bot/commands", {
      data: { kind: "stop" },
    })
    expect(command.status()).toBe(401)
    for (const key of [MADE_UP_KEY, "", "off"]) {
      const response = await request.post("/api/session", { data: { key } })
      expect(response.status()).toBe(401)
      expect(response.headers()["set-cookie"]).toBeUndefined()
      expect(await response.json()).toMatchObject({ reason: "locked" })
    }
  })
})

test.describe("a production build started with OWNER_LOCK=off", () => {
  test.use({ baseURL: addressOf(PORT) })

  test("there is no lock: nothing to sign in to and nothing to sign out of", async ({
    page,
    request,
  }) => {
    await page.goto("/sign-in?next=%2Fbot")
    expect(where(page)).toBe("/bot")
    await expect(
      seen(page.getByRole("main")).getByRole("heading", {
        name: "Real money",
        exact: true,
      })
    ).toBeVisible()
    await openUserMenu(page)
    await expect(signOutItem(page)).toHaveCount(0)
    expect(await (await request.get("/api/session")).json()).toEqual({
      lock: "open",
    })
    const response = await request.post("/api/session", {
      data: { key: MADE_UP_KEY },
    })
    expect(response.status()).toBe(409)
    expect(response.headers()["set-cookie"]).toBeUndefined()
  })
})
