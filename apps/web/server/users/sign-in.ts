/**
 * Signing in with a link that comes by mail. Anybody may ask these three, so `openRoute` of `../http.ts`
 * stands in front of them. The pages are in `app/sign-in`, the rows in `packages/db/src/sign-in-links.ts`.
 *
 * 1. `ask`: an address. A link goes to it when it is a user's. The answer is the same for every address, and comes
 *    before anybody looks, so neither its words nor its time say who has an account.
 * 2. `press`: the button on the page behind the link. A scanner that opens the link uses nothing up: what is
 *    secret is not even sent then. In the browser that asked it signs in. Any other one gets a code.
 * 3. `type`: that code, in the browser that asked. So whoever gets somebody to press a link that they asked for
 *    themselves has nothing without the code.
 *
 * Links and the name of the browser are random, and only their hashes are kept.
 */
import { createHash, createHmac, randomBytes, randomInt } from "node:crypto"

import {
  addSignInLink,
  takeSignInCode,
  pressSignInLink,
  type UserRef,
} from "@ktrader/db/sign-in-links"
import { findUserByEmail, listUsers } from "@ktrader/db/tenant-users"
import { OWNER_ACCOUNT } from "@ktrader/db/schema-base"

import { isEmail } from "../../lib/owner/email"
import type { LinkAnswer } from "../../lib/owner/sign-in"
import { noKey } from "../../lib/owner/lock"
import type { Lock } from "../../lib/owner/lock"
import {
  makeMemberSession,
  makeSession,
  needsSecureCookie,
  SESSION_MS,
  sessionCookie,
} from "../../lib/owner/session"
import { isObject, refuse, tooMany } from "../http"
import type { Asked } from "../http"
import { networkAddressOf } from "../limits"
import type { Limiter } from "../limits"
import { signInMail } from "../mail/texts"
import type { Mailer } from "../mail/send"

import type { AsOperator } from "./store"

const MINUTE = 60_000
/** How long a link works. */
export const LINK_MS = 15 * MINUTE
/** And the code that it gives on another device. */
export const CODE_MS = 10 * MINUTE
/** So many mails to one address within `LIMIT_MS`, whoever asks for them. */
export const MAILS_TO_ONE = 5
/** So many requests of each of the three from one network address. */
export const TRIES_FROM_ONE = 20
export const LIMIT_MS = 15 * MINUTE

/** Names the browser that asked for a link. It opens nothing by itself. */
export const BROWSER_COOKIE = "ktrader-sign-in"
/** As long as the link and then the code can take, and some more. */
const BROWSER_SECONDS = 60 * 60

const SECRET_BYTES = 32
/** What `secret` makes. */
const SECRET = /^[A-Za-z0-9_-]{43}$/
const CODE = /^\d{6}$/

const secret = (): string => randomBytes(SECRET_BYTES).toString("base64url")
const hashOf = (text: string): string =>
  createHash("sha256").update(text).digest("hex")
/** Six digits are soon tried through, so whoever can read the table has to know the access key as well. */
const codeHashOf = (key: string, code: string): string =>
  createHmac("sha256", key).update(`ktrader sign-in code ${code}`).digest("hex")

const NOT_LOCKED = {
  reason: "not_locked",
  error: "This server has no lock, so there is nothing to sign in to.",
}
export const NO_MAIL = {
  reason: "no_mail",
  error:
    "ktrader cannot send mail yet, so signing in by email does not work at the moment.",
}
const NO_EMAIL = {
  reason: "no_email",
  error:
    "That is not a whole email address. It looks like name@example.com. Check it, then try again.",
}
const LINK_OVER = {
  reason: "link_over",
  error:
    "This link does not work any more. A link works once, and for 15 minutes. Ask for a new one.",
}
const CODE_WRONG = {
  reason: "code_wrong",
  error:
    "That code is not right, or it is too old. Check the six digits, or ask for a new link.",
}

export interface MailSignInParts {
  lock(): Lock
  now(): number
  mailer(): Mailer | null
  asOperator: AsOperator
  /** What goes on after the answer: `waitUntil` of `../running.ts`. */
  after(work: Promise<unknown>): void
  limits: {
    /** By the address that gets the mail. */
    to: Limiter
    /** By the network address of who asks, for each of the three. */
    asks: Limiter
    presses: Limiter
    types: Limiter
  }
}

/** The name of this browser, or null when it has none that we could have given. */
function browserOf(headers: Headers): string | null {
  const pairs = (headers.get("cookie") ?? "").split(";")
  const value = pairs
    .map((pair) => pair.trim().split("="))
    .find(([name]) => name === BROWSER_COOKIE)?.[1]
  return value !== undefined && SECRET.test(value) ? value : null
}

const browserCookie = (value: string, isSecure: boolean): string =>
  [
    `${BROWSER_COOKIE}=${value}`,
    "Path=/",
    `Max-Age=${value === "" ? 0 : BROWSER_SECONDS}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(isSecure ? ["Secure"] : []),
  ].join("; ")

const textOf = (body: unknown, name: string): string => {
  const value = isObject(body) ? body[name] : undefined
  return typeof value === "string" ? value.trim() : ""
}

const answer = (value: LinkAnswer, cookies: readonly string[] = []) => {
  const headers = new Headers({ "Cache-Control": "no-store" })
  for (const cookie of cookies) headers.append("Set-Cookie", cookie)
  return Response.json(value, { headers })
}

export function mailSignIn({
  lock: lockNow,
  now,
  mailer,
  asOperator,
  after,
  limits,
}: MailSignInParts) {
  type Handler = (asked: Asked<unknown>) => Promise<Response>

  /** What all three check first: a lock to sign in to, and not too often from one place. */
  const guarded =
    (
      limiter: Limiter,
      work: (asked: Asked<unknown>, key: string) => Promise<Response>
    ): Handler =>
    async (asked) => {
      const lock = lockNow()
      if (lock.state === "open") return refuse(409, NOT_LOCKED)
      if (lock.state === "no_key") return refuse(401, noKey(lock.onVercel))
      const taken = await limiter.take(networkAddressOf(asked.request.headers))
      return taken.ok ? work(asked, lock.key) : tooMany(taken.waitMs)
    }

  async function signedIn(
    request: Request,
    key: string,
    user: UserRef
  ): Promise<Response> {
    const until = now() + SESSION_MS
    const session =
      user.accountId === OWNER_ACCOUNT
        ? await makeSession(key, until)
        : await makeMemberSession(key, user, until)
    const isSecure = needsSecureCookie(request)
    return answer({ kind: "signed_in" }, [
      sessionCookie(session, isSecure),
      browserCookie("", isSecure),
    ])
  }

  /** Sends the link when the address is that of somebody who may come in. */
  async function sendLink(
    mail: Mailer,
    email: string,
    browser: string
  ): Promise<void> {
    const token = secret()
    const user = await asOperator("send a link to sign in", async (scope) => {
      const found = await findUserByEmail(scope, email)
      if (!found) return null
      const isOwner = found.accountId === OWNER_ACCOUNT
      const [member] = isOwner ? [] : await listUsers(scope, found.userId)
      if (!isOwner && member?.state !== "active") return null
      await addSignInLink(
        scope,
        {
          accountId: found.accountId,
          userId: found.userId,
          linkHash: hashOf(token),
          browserHash: hashOf(browser),
          expiresTs: now() + LINK_MS,
        },
        now()
      )
      return found
    })
    if (!user?.email) return
    await mail.send(
      signInMail({
        to: user.email,
        firstName: user.firstName,
        site: mail.site,
        token,
        minutes: LINK_MS / MINUTE,
      })
    )
  }

  const ask = guarded(limits.asks, async ({ request, body }) => {
    const mail = mailer()
    if (!mail) return refuse(503, NO_MAIL)
    const email = textOf(body, "email").toLowerCase()
    if (!isEmail(email)) return refuse(400, NO_EMAIL)
    const taken = await limits.to.take(email)
    if (!taken.ok) return tooMany(taken.waitMs)
    // A browser keeps its name, so that the first of two mails works as well as the second.
    const browser = browserOf(request.headers) ?? secret()
    after(sendLink(mail, email, browser))
    return answer({ kind: "asked" }, [
      browserCookie(browser, needsSecureCookie(request)),
    ])
  })

  const press = guarded(limits.presses, async ({ request, body }, key) => {
    const token = textOf(body, "token")
    if (!SECRET.test(token)) return refuse(410, LINK_OVER)
    const browser = browserOf(request.headers)
    const code = String(randomInt(1_000_000)).padStart(6, "0")
    const use = await asOperator("use a link to sign in", (scope) =>
      pressSignInLink(
        scope,
        {
          linkHash: hashOf(token),
          browserHash: browser && hashOf(browser),
          code: { hash: codeHashOf(key, code), expiresTs: now() + CODE_MS },
        },
        now()
      )
    )
    if (use.kind === "over") return refuse(410, LINK_OVER)
    return use.kind === "code"
      ? answer({ kind: "code", code })
      : signedIn(request, key, use.user)
  })

  const type = guarded(limits.types, async ({ request, body }, key) => {
    const code = textOf(body, "code").replace(/\s/g, "")
    const browser = browserOf(request.headers)
    if (!CODE.test(code) || browser === null) return refuse(401, CODE_WRONG)
    const user = await asOperator("use a code to sign in", (scope) =>
      takeSignInCode(
        scope,
        { browserHash: hashOf(browser), codeHash: codeHashOf(key, code) },
        now()
      )
    )
    return user ? signedIn(request, key, user) : refuse(401, CODE_WRONG)
  })

  return { ask, press, type }
}
