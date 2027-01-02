import { expect } from "@playwright/test"
import type { BrowserContext, Page } from "@playwright/test"

import type { LinkAnswer } from "../lib/owner/sign-in"
import type { UserList } from "../lib/users/api"

import { addressOf, LOCKED_PORT, PORT } from "./servers"
import { accessibilityProblems, seen, watched } from "./support"

/**
 * The screens of signing in by mail and of the users. These servers have no database and send no mail, so the
 * test answers for `/api`. What the server does is in `server/users/sign-in.test.ts` and `service.test.ts`, over
 * a real Postgres. Every name and address is invented.
 */
const SCREENS = "test-results/screens"
const EMAIL = "ruth@example.com"
const TOKEN = "made-up-link-that-opens-nothing"

/** Answers for one address, and keeps what was sent there. */
async function answer(
  context: BrowserContext,
  path: string,
  body: object,
  status = 200
): Promise<unknown[]> {
  const sent: unknown[] = []
  await context.route(`**${path}`, async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ status, json: body })
  })
  return sent
}
const say = (kind: LinkAnswer): LinkAnswer => kind

async function expectFits(page: Page): Promise<void> {
  expect(await accessibilityProblems(page)).toEqual([])
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth
    )
  ).toBe(true)
}

/** Types an address and sends it. A click before the page's scripts have started does nothing, so it tries again. */
async function askFor(page: Page, email: string): Promise<void> {
  await expect(async () => {
    await page.getByLabel("Email address", { exact: true }).fill(email)
    await page.getByRole("button", { name: "Continue" }).click()
    await expect(
      page.getByRole("heading", { name: "Check your email" })
    ).toBeVisible({ timeout: 3_000 })
  }).toPass()
}

// These meet answers of 401 and more, which the other `test` takes for errors.
watched.describe("signing in by mail", () => {
  watched.use({ baseURL: addressOf(LOCKED_PORT) })

  watched(
    "asks for the address, says to check the mail, and takes the code of another device",
    async ({ page, context }, info) => {
      const asked = await answer(
        context,
        "/api/session/email",
        say({ kind: "asked" })
      )
      const typed = await answer(
        context,
        "/api/session/code",
        say({ kind: "signed_in" })
      )
      await page.goto("/sign-in?next=%2Fbot")
      await expectFits(page)
      await askFor(page, EMAIL)
      expect(asked.at(-1)).toEqual({ email: EMAIL })
      await expect(page.getByText(EMAIL)).toBeVisible()
      await expectFits(page)
      await page.screenshot({
        path: `${SCREENS}/check-your-email-${info.project.name}.png`,
        fullPage: true,
      })

      // Loaded again, such as by a phone that came back from the mail program: it still waits for the code.
      await page.reload()
      const code = page.getByLabel("Code", { exact: true })
      await expect(code).toBeVisible()
      await code.fill("12")
      await page.getByRole("button", { name: "Sign in" }).click()
      await expect(page.getByText("The code has six digits.")).toBeVisible()
      expect(typed).toEqual([])
      await code.fill("123 456")
      const leaves = page.waitForRequest((request) =>
        request.url().endsWith("/bot")
      )
      await page.getByRole("button", { name: "Sign in" }).click()
      await leaves
      expect(typed).toHaveLength(1)
    }
  )

  watched(
    "opening the link of a mail uses nothing up, and pressing it in another browser shows the code",
    async ({ page, context }, info) => {
      const pressed = await answer(
        context,
        "/api/session/link",
        say({ kind: "code", code: "123456" })
      )
      const urls: string[] = []
      page.on("request", (request) => urls.push(request.url()))
      await page.goto(`/sign-in/link#${TOKEN}`)
      const press = page.getByRole("button", { name: "Sign in" })
      await expect(press).toBeEnabled()
      await expectFits(page)
      await page.screenshot({
        path: `${SCREENS}/press-the-link-${info.project.name}.png`,
      })
      expect(pressed).toEqual([])
      // No server along the way, and no log of one, gets to see the secret.
      expect(
        urls.filter((url) => url.includes(TOKEN) && !url.includes("#"))
      ).toEqual([])

      await press.click()
      await expect(
        page.getByRole("heading", {
          name: "Type this code on your other device",
        })
      ).toBeFocused()
      await expect(page.getByText("123", { exact: false }).last()).toBeVisible()
      expect(pressed).toEqual([{ token: TOKEN }])
      expect(page.url()).not.toContain(TOKEN)
      await expectFits(page)
      await page.screenshot({
        path: `${SCREENS}/code-${info.project.name}.png`,
      })
    }
  )

  watched(
    "a link that is over says so and leads to a new one",
    async ({ page, context }, info) => {
      const why = "This link was used already, or it is older than 15 minutes."
      await answer(
        context,
        "/api/session/link",
        { reason: "link_over", error: why },
        410
      )
      await page.goto(`/sign-in/link#${TOKEN}`)
      await page.getByRole("button", { name: "Sign in" }).click()
      await expect(page.getByText(why)).toBeVisible()
      await expectFits(page)
      await page.screenshot({
        path: `${SCREENS}/link-over-${info.project.name}.png`,
      })
      await page.getByRole("link", { name: "Get a new link" }).click()
      await page.waitForURL("**/sign-in")
    }
  )

  watched(
    "where no mail can be sent, the access key takes its place",
    async ({ page, context }) => {
      const why = "ktrader cannot send mail yet."
      await answer(
        context,
        "/api/session/email",
        { reason: "no_mail", error: why },
        503
      )
      await page.goto("/sign-in")
      const key = page.getByLabel("Access key", { exact: true })
      await expect(async () => {
        await page.getByLabel("Email address", { exact: true }).fill(EMAIL)
        await page.getByRole("button", { name: "Continue" }).click()
        await expect(key).toBeVisible({ timeout: 3_000 })
      }).toPass()
      await expect(page.getByText(why)).toBeVisible()
    }
  )
})

const DAY_MS = 86_400_000
const ADDED = Date.UTC(2027, 0, 2, 15)
const LIST: UserList = {
  users: [
    {
      ...{ id: "user-a", firstName: "Ruth", lastName: "Example", email: EMAIL },
      ...{ state: "invited", addedTs: ADDED, invitedTs: ADDED, lastTs: null },
    },
    {
      ...{ id: "user-b", firstName: "Quin", lastName: "Sample" },
      ...{
        email: "quin@example.com",
        state: "active",
        addedTs: ADDED - DAY_MS,
      },
      ...{ invitedTs: ADDED - DAY_MS, lastTs: ADDED },
    },
  ],
  ownEmail: null,
  canMail: true,
}

watched(
  "the super user adds somebody, and is asked what happens with the bots of somebody who is switched off",
  async ({ page, context }, info) => {
    watched.slow()
    let list: UserList = { ...LIST, users: [] }
    const asks =
      "2 bots of Quin Sample trade right now. Say whether they stop or go on."
    const sent: Record<string, unknown>[] = []
    await context.route("**/api/users", async (route) => {
      if (route.request().method() === "GET")
        return route.fulfill({ json: list })
      const change = route.request().postDataJSON() as Record<string, unknown>
      sent.push(change)
      if (change.kind === "switch_off" && change.bots === undefined)
        return route.fulfill({
          status: 409,
          json: { reason: "bots_trade", error: asks },
        })
      list = LIST
      return route.fulfill({
        json: { said: "It is done.", problem: null, list },
      })
    })
    await page.goto(`${addressOf(PORT)}/settings/users`)
    const main = seen(page.getByRole("main"))
    await expect(main.getByText("You are the only one.")).toBeVisible()
    await main.getByRole("button", { name: "Add a user" }).click()
    const window = page.getByRole("dialog")
    await expect(
      window.getByRole("button", { name: "Add and invite" })
    ).toBeDisabled()
    await window.getByLabel("First name").fill("Ruth")
    await window.getByLabel("Last name").fill("Example")
    await window.getByLabel("Email address").fill(EMAIL)
    await expectFits(page)
    await page.screenshot({
      path: `${SCREENS}/add-a-user-${info.project.name}.png`,
    })
    await window.getByRole("button", { name: "Add and invite" }).click()
    await expect(window).toHaveCount(0)
    await expect(main.getByText("It is done.")).toBeVisible()
    await expect(main.getByText("Ruth Example")).toBeVisible()
    await expect(main.getByText("Invited", { exact: true })).toBeVisible()
    await expectFits(page)
    await page.screenshot({
      path: `${SCREENS}/users-${info.project.name}.png`,
      fullPage: true,
    })

    await main
      .getByRole("listitem")
      .filter({ hasText: "Quin Sample" })
      .getByRole("button", { name: "Switch off" })
      .click()
    await window.getByRole("button", { name: "Switch off" }).click()
    await expect(window.getByText(asks)).toBeVisible()
    await window.getByText("Let their bots go on").click()
    await expectFits(page)
    await page.screenshot({
      path: `${SCREENS}/switch-off-${info.project.name}.png`,
    })
    await window.getByRole("button", { name: "Switch off" }).click()
    await expect(window).toHaveCount(0)
    expect(sent).toEqual([
      ...[
        { kind: "add", firstName: "Ruth", lastName: "Example", email: EMAIL },
      ],
      ...[{ kind: "switch_off", id: "user-b" }],
      ...[{ kind: "switch_off", id: "user-b", bots: "keep" }],
    ])
  }
)
