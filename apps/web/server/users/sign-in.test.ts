/** The three steps of signing in by mail, over a real Postgres, as the routes run them. Nothing leaves this process. */
import type * as Db from "@ktrader/db"
import { setAccountState } from "@ktrader/db/accounts"
import { auditLog, signInLinks } from "@ktrader/db/schema"
import { OWNER_ACCOUNT } from "@ktrader/db/schema-base"
import { createTenant, saveUserProfile } from "@ktrader/db/tenant-users"
import {
  deployAndSignIn,
  openTestDatabase,
  signInAsOwner,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"

import type { Lock } from "../../lib/owner/lock"
import {
  readSession,
  SESSION_COOKIE,
  SESSION_MS,
} from "../../lib/owner/session"
import { MADE_UP_KEY } from "../../lib/owner/testing"
import { openRoute } from "../http"
import { memoryLimiter } from "../limits"
import type { Mail } from "../mail/send"

import {
  BROWSER_COOKIE,
  CODE_MS,
  LIMIT_MS,
  LINK_MS,
  mailSignIn,
  MAILS_TO_ONE,
  TRIES_FROM_ONE,
} from "./sign-in"
import { asOperator } from "./store"

const { world } = vi.hoisted(() => ({
  world: { db: null as Db.Db | null },
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getDb: () => Promise.resolve(world.db),
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/headers", () => ({
  cookies: () => Promise.reject(new Error("No session is read here.")),
  headers: () => Promise.reject(new Error("No header is read here.")),
}))

const SITE = "https://ktrader.test"
const NOW = Date.UTC(2027, 0, 2, 12)
const MEMBER = {
  ...{ accountId: "tenant-ruth", userId: "user-ruth" },
  ...{ firstName: "Ruth", lastName: "Example", email: "ruth@example.com" },
}
const open = asOperator("test")

let test: TestDatabase
let now = NOW
let lock: Lock
let sent: Mail[] = []
let canMail = true
let after: Promise<unknown>[] = []
let steps: ReturnType<typeof routes>

const limiter = (most: number) =>
  memoryLimiter({ most, withinMs: LIMIT_MS, now: () => now })
function routes() {
  const { ask, press, type } = mailSignIn({
    lock: () => lock,
    now: () => now,
    mailer: () =>
      canMail
        ? {
            site: SITE,
            send: (mail) => Promise.resolve(void sent.push(mail)),
          }
        : null,
    asOperator: open,
    after: (work) => void after.push(work),
    limits: {
      to: limiter(MAILS_TO_ONE),
      asks: limiter(TRIES_FROM_ONE),
      presses: limiter(TRIES_FROM_ONE),
      types: limiter(TRIES_FROM_ONE),
    },
  })
  return {
    ask: openRoute(ask),
    press: openRoute(press),
    type: openRoute(type),
  }
}

beforeAll(async () => {
  // As on our server, where the load balancer names the caller.
  vi.stubEnv("KTRADER_BALANCER", "on")
  test = await openTestDatabase()
  await signInAsOwner(test)
  await deployAndSignIn(test, "ktrader_runtime, made after accounts")
  world.db = test.db
  await open("add a user", (scope) => createTenant(scope, MEMBER, NOW))
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await test.close()
})
beforeEach(async () => {
  now = NOW
  lock = { state: "locked", key: MADE_UP_KEY }
  sent = []
  after = []
  canMail = true
  steps = routes()
  await open("begin anew", async (scope) => {
    await scope.db.delete(signInLinks)
    await setAccountState(scope, MEMBER.accountId, "active")
  })
})

/** One browser: it keeps its cookies, and every request of it comes from one network address. */
function browser(address = "203.0.113.7") {
  const jar = new Map<string, string>()
  const cookies: string[] = []
  return {
    jar,
    /** Every `Set-Cookie` that came, whole. */
    cookies,
    async send(
      step: keyof typeof steps,
      body: object,
      headers: Record<string, string> = {}
    ) {
      const response = await steps[step](
        new Request(`${SITE}/api/session/${step}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: SITE,
            host: new URL(SITE).host,
            "x-forwarded-for": address,
            cookie: [...jar]
              .map(([name, value]) => `${name}=${value}`)
              .join("; "),
            ...headers,
          },
          body: JSON.stringify(body),
        })
      )
      for (const line of response.headers.getSetCookie()) {
        cookies.push(line)
        const [pair = ""] = line.split(";")
        const at = pair.indexOf("=")
        const value = pair.slice(at + 1)
        if (value === "") jar.delete(pair.slice(0, at))
        else jar.set(pair.slice(0, at), value)
      }
      await Promise.all(after)
      return {
        status: response.status,
        body: (await response.json()) as Record<string, string>,
      }
    },
    session: () => readSession(MADE_UP_KEY, jar.get(SESSION_COOKIE), now),
  }
}

/** The secret of the newest mail, as a browser finds it behind `#`. */
const tokenOf = (mail = sent.at(-1)): string =>
  /\/sign-in\/link#([\w-]+)/.exec(mail?.text ?? "")?.[1] ?? "no link"

async function asked(from = browser(), email = MEMBER.email) {
  expect(await from.send("ask", { email })).toEqual({
    status: 200,
    body: { kind: "asked" },
  })
  return from
}

it("signs in the browser that asked, with one press on the link of the mail", async () => {
  const here = await asked()
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ to: MEMBER.email })
  expect(await here.send("press", { token: tokenOf() })).toEqual({
    status: 200,
    body: { kind: "signed_in" },
  })
  expect(await here.session()).toEqual({
    who: "member",
    accountId: MEMBER.accountId,
    userId: MEMBER.userId,
    sinceTs: now,
  })
  expect(here.jar.has(BROWSER_COOKIE)).toBe(false)
  for (const cookie of here.cookies) {
    expect(cookie).toContain("; HttpOnly")
    expect(cookie).toContain("; SameSite=Lax")
    expect(cookie).toContain("; Secure")
  }
  expect(
    here.cookies.find((line) => line.startsWith(`${SESSION_COOKIE}=`))
  ).toContain(`Max-Age=${SESSION_MS / 1000}`)
})

it("keeps nothing in the database that opens anything", async () => {
  const here = await asked()
  const token = tokenOf()
  const elsewhere = browser("198.51.100.4")
  const { body } = await elsewhere.send("press", { token })
  const rows = await open("look", ({ db }) => db.select().from(signInLinks))
  const kept = JSON.stringify(rows)
  expect(rows).toHaveLength(1)
  for (const secret of [token, here.jar.get(BROWSER_COOKIE), body.code])
    expect(kept).not.toContain(secret)
})

it("takes a link once", async () => {
  const here = await asked()
  const token = tokenOf()
  await here.send("press", { token })
  for (const again of [here, browser()])
    expect(await again.send("press", { token })).toMatchObject({
      status: 410,
      body: { reason: "link_over" },
    })
})

it("takes no link that is too old, and none that was changed", async () => {
  const here = await asked()
  const token = tokenOf()
  const other = token.startsWith("A")
    ? `B${token.slice(1)}`
    : `A${token.slice(1)}`
  for (const changed of [other, token.slice(1), `${token}A`, "", "a b"])
    expect((await here.send("press", { token: changed })).status).toBe(410)
  now += LINK_MS
  expect((await here.send("press", { token })).status).toBe(410)
  expect(await here.session()).toBeNull()
})

it("gives a code on another device, which signs in the browser that asked and no other", async () => {
  const here = await asked()
  const phone = browser("198.51.100.4")
  const { body } = await phone.send("press", { token: tokenOf() })
  expect(body).toEqual({ kind: "code", code: expect.stringMatching(/^\d{6}$/) })
  expect(await phone.session()).toBeNull()
  const code = body.code ?? ""
  // Somebody who saw the code has nothing with it, also after asking for a link of their own.
  const stranger = browser("192.0.2.1")
  expect((await stranger.send("type", { code })).status).toBe(401)
  await asked(stranger, "nobody@example.com")
  expect((await stranger.send("type", { code })).status).toBe(401)
  expect(
    await here.send("type", { code: `${code.slice(0, 3)} ${code.slice(3)}` })
  ).toEqual({ status: 200, body: { kind: "signed_in" } })
  expect(await here.session()).toMatchObject({ userId: MEMBER.userId })
  // Once, like the link.
  await asked(here)
  expect((await here.send("type", { code })).status).toBe(401)
})

it("takes no code that is too old", async () => {
  const here = await asked()
  const { body } = await browser("198.51.100.4").send("press", {
    token: tokenOf(),
  })
  now += CODE_MS
  expect((await here.send("type", { code: body.code })).status).toBe(401)
})

it("says and sets the same for an address that nobody has, and sends nothing", async () => {
  const known = browser()
  const unknown = browser()
  await asked(known)
  await asked(unknown, "nobody@example.com")
  expect(sent).toHaveLength(1)
  const shape = (lines: string[]) =>
    lines.map((line) => line.replace(/=[\w-]{43};/, "=random;"))
  expect(shape(unknown.cookies)).toEqual(shape(known.cookies))
})

it("answers before anybody has looked whether the address is known", async () => {
  let isSent = false
  const slow = mailSignIn({
    ...{ lock: () => lock, now: () => now },
    mailer: () => ({ site: SITE, send: () => Promise.resolve() }),
    asOperator: () => new Promise(() => undefined),
    after: () => void (isSent = true),
    limits: {
      to: limiter(1),
      asks: limiter(1),
      presses: limiter(1),
      types: limiter(1),
    },
  })
  const answer = await openRoute(slow.ask)(
    new Request(`${SITE}/api/session/email`, {
      method: "POST",
      headers: {
        ...{ "content-type": "application/json", origin: SITE },
        host: new URL(SITE).host,
      },
      body: JSON.stringify({ email: MEMBER.email }),
    })
  )
  expect([answer.status, isSent]).toEqual([200, true])
})

it("knows an address however it is typed, and refuses what is none", async () => {
  await asked(browser(), "  Ruth@Example.COM ")
  expect(sent).toHaveLength(1)
  for (const email of ["", "ruth", "ruth@", "a b@example.com"])
    expect(await browser().send("ask", { email })).toMatchObject({
      status: 400,
      body: { reason: "no_email" },
    })
})

it("sends at most five mails to one address, whoever asks, and says the same for an unknown one", async () => {
  for (const email of [MEMBER.email, "nobody@example.com"]) {
    for (let n = 0; n < MAILS_TO_ONE; n++)
      await asked(browser(`198.51.100.${n}`), email)
    expect(await browser("198.51.100.99").send("ask", { email })).toMatchObject(
      {
        status: 429,
      }
    )
  }
  expect(sent).toHaveLength(MAILS_TO_ONE)
  now += LIMIT_MS
  await asked()
})

it("takes at most twenty tries of each step from one place", async () => {
  const here = browser()
  for (const [step, body] of [
    ["ask", { email: "" }],
    ["press", { token: "no" }],
    ["type", { code: "1" }],
  ] as const) {
    for (let n = 0; n < TRIES_FROM_ONE; n++)
      expect((await here.send(step, body)).status).not.toBe(429)
    expect((await here.send(step, body)).status).toBe(429)
  }
  await asked(browser("192.0.2.200"))
})

it("sends no link to somebody who is switched off, and takes none from before", async () => {
  const here = await asked()
  const token = tokenOf()
  await open("switch off", (scope) =>
    setAccountState(scope, MEMBER.accountId, "suspended")
  )
  await asked(browser())
  expect(sent).toHaveLength(1)
  expect((await here.send("press", { token })).status).toBe(410)
})

it("signs the super user in too, once they have entered an address", async () => {
  const email = "owner@example.com"
  await asked(browser(), email)
  expect(sent).toHaveLength(0)
  await open("enter an address", (scope) =>
    saveUserProfile(scope, {
      ...{ accountId: OWNER_ACCOUNT, userId: "owner", email },
      ...{ firstName: "Owner", lastName: "" },
    })
  )
  const here = await asked(browser(), email)
  await here.send("press", { token: tokenOf() })
  expect(await here.session()).toEqual({ who: "owner", sinceTs: now })
})

it("says that mail does not work, in place of a promise", async () => {
  canMail = false
  expect(await browser().send("ask", { email: MEMBER.email })).toMatchObject({
    status: 503,
    body: { reason: "no_mail" },
  })
})

it("signs nobody in where there is no lock or no key", async () => {
  for (const [state, status] of [
    [{ state: "open" }, 409],
    [{ state: "no_key", onVercel: false }, 401],
  ] as const) {
    lock = state
    for (const step of ["ask", "press", "type"] as const)
      expect((await browser().send(step, {})).status).toBe(status)
  }
})

it("takes nothing that another site sends", async () => {
  const here = await asked()
  const token = tokenOf()
  const elsewhere = { origin: "https://elsewhere.example" }
  expect((await here.send("press", { token }, elsewhere)).status).toBe(403)
  expect((await here.send("press", { token })).status).toBe(200)
})

it("keeps addresses, links and codes out of the log", async () => {
  const lines: unknown[] = []
  for (const way of ["log", "warn", "error"] as const)
    vi.spyOn(console, way).mockImplementation(
      (...said) => void lines.push(said)
    )
  const here = await asked()
  const token = tokenOf()
  const { body } = await browser("198.51.100.4").send("press", { token })
  await here.send("type", { code: body.code })
  await asked(browser(), "nobody@example.com")
  const audit = await open("look", ({ db }) => db.select().from(auditLog))
  expect(audit.length).toBeGreaterThan(0)
  const said = JSON.stringify([lines, audit])
  for (const secret of [MEMBER.email, "nobody@", token, body.code])
    expect(said).not.toContain(secret)
  vi.restoreAllMocks()
})
