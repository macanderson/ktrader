import { describe, expect, it } from "vitest"

import {
  carriesJobSecret,
  isAccessKey,
  makeMemberSession,
  makeSession,
  needsSecureCookie,
  readSession,
  sameText,
  SESSION_COOKIE,
  SESSION_MS,
  sessionCookie,
  verifySession,
} from "./session"
import { MADE_UP_JOB_SECRET, MADE_UP_KEY, OTHER_MADE_UP_KEY } from "./testing"

const NOW = Date.UTC(2026, 11, 28, 12)
const LATER = NOW + SESSION_MS

/** A session's parts: version, expiry, signature. */
const partsOf = (session: string): [string, string, string] => {
  const [version = "", expiry = "", signature = ""] = session.split(".")
  return [version, expiry, signature]
}

describe("makeSession", () => {
  it("writes the version, the expiry and a signature of 64 hex digits", async () => {
    const session = await makeSession(MADE_UP_KEY, LATER)
    expect(session).toMatch(/^v1\.\d+\.[0-9a-f]{64}$/)
    expect(partsOf(session)[1]).toBe(String(LATER))
  })

  it("makes the same session for the same key and expiry, and no other", async () => {
    const session = await makeSession(MADE_UP_KEY, LATER)
    expect(await makeSession(MADE_UP_KEY, LATER)).toBe(session)
    expect(await makeSession(MADE_UP_KEY, LATER + 1)).not.toBe(session)
    expect(await makeSession(OTHER_MADE_UP_KEY, LATER)).not.toBe(session)
  })

  it("never carries the key or a part of it", async () => {
    const session = await makeSession(MADE_UP_KEY, LATER)
    expect(session).not.toContain(MADE_UP_KEY)
    expect(session).not.toContain(MADE_UP_KEY.slice(0, 8))
  })
})

describe("verifySession", () => {
  it("accepts a session of its own key until just before it runs out", async () => {
    const session = await makeSession(MADE_UP_KEY, LATER)
    expect(await verifySession(MADE_UP_KEY, session, NOW)).toBe(true)
    expect(await verifySession(MADE_UP_KEY, session, LATER - 1)).toBe(true)
  })

  it("refuses a session that has run out", async () => {
    const session = await makeSession(MADE_UP_KEY, LATER)
    expect(await verifySession(MADE_UP_KEY, session, LATER)).toBe(false)
    expect(await verifySession(MADE_UP_KEY, session, LATER + 1)).toBe(false)
    const old = await makeSession(MADE_UP_KEY, NOW - 1)
    expect(await verifySession(MADE_UP_KEY, old, NOW)).toBe(false)
  })

  it("refuses an expiry that was changed", async () => {
    const [version, , signature] = partsOf(
      await makeSession(MADE_UP_KEY, NOW - 1)
    )
    // The old signature under a later date: a session that ran out, made young again.
    for (const expiry of [LATER, NOW + 1, 9_999_999_999_999])
      expect(
        await verifySession(
          MADE_UP_KEY,
          `${version}.${expiry}.${signature}`,
          NOW
        )
      ).toBe(false)
  })

  it("refuses a signature that was changed", async () => {
    const session = await makeSession(MADE_UP_KEY, LATER)
    const [version, expiry, signature] = partsOf(session)
    const last = signature.at(-1) === "0" ? "1" : "0"
    const changed = [
      `${signature.slice(0, -1)}${last}`,
      signature.slice(0, -1),
      `${signature}0`,
      signature.toUpperCase(),
      "0".repeat(64),
      "",
    ]
    for (const other of changed)
      expect(
        await verifySession(MADE_UP_KEY, `${version}.${expiry}.${other}`, NOW)
      ).toBe(false)
  })

  it("refuses another version, even with the right signature for it", async () => {
    const [, expiry, signature] = partsOf(await makeSession(MADE_UP_KEY, LATER))
    for (const version of ["v2", "v0", "V1", "", "v1 "])
      expect(
        await verifySession(
          MADE_UP_KEY,
          `${version}.${expiry}.${signature}`,
          NOW
        )
      ).toBe(false)
  })

  it("refuses the session of another key, so a new key signs everybody out", async () => {
    const session = await makeSession(MADE_UP_KEY, LATER)
    expect(await verifySession(OTHER_MADE_UP_KEY, session, NOW)).toBe(false)
    expect(await verifySession(`${MADE_UP_KEY}x`, session, NOW)).toBe(false)
  })

  it("refuses everything when there is no key to have signed it", async () => {
    const session = await makeSession(MADE_UP_KEY, LATER)
    expect(await verifySession("", session, NOW)).toBe(false)
    expect(await verifySession("", `v1.${LATER}.${"0".repeat(64)}`, NOW)).toBe(
      false
    )
    await expect(makeSession("", LATER)).rejects.toThrow()
  })

  it("refuses whatever is not a session", async () => {
    const session = await makeSession(MADE_UP_KEY, LATER)
    const [version, expiry, signature] = partsOf(session)
    const garbage = [
      undefined,
      null,
      "",
      "garbage",
      "..",
      "v1",
      `v1.${expiry}`,
      MADE_UP_KEY,
      `${session}.more`,
      `${session} `,
      ` ${session}`,
      `${version}.0${expiry}.${signature}`,
      `${version}.${expiry}.0.${signature}`,
      `${version}.-${expiry}.${signature}`,
      `${version}.${expiry}e0.${signature}`,
      `${version}.Infinity.${signature}`,
      `${version}.NaN.${signature}`,
      `${version}.${"9".repeat(17)}.${signature}`,
      "x".repeat(10_000),
    ]
    for (const cookie of garbage)
      expect(
        await verifySession(MADE_UP_KEY, cookie, NOW),
        String(cookie)
      ).toBe(false)
  })
})

describe("sameText", () => {
  it("tells the same text from any other, whatever their lengths", async () => {
    expect(await sameText("abc", "abc")).toBe(true)
    expect(await sameText("", "")).toBe(true)
    expect(await sameText("abc", "abd")).toBe(false)
    expect(await sameText("abc", "abcd")).toBe(false)
    expect(await sameText("abc", "")).toBe(false)
    expect(await sameText("a".repeat(100_000), "a")).toBe(false)
  })
})

describe("isAccessKey", () => {
  it("accepts the key, also with a space or a line end that came with pasting", async () => {
    expect(await isAccessKey(MADE_UP_KEY, MADE_UP_KEY)).toBe(true)
    expect(await isAccessKey(` ${MADE_UP_KEY}\n`, MADE_UP_KEY)).toBe(true)
  })

  it("refuses everything else", async () => {
    for (const typed of [
      "",
      MADE_UP_KEY.slice(0, -1),
      `${MADE_UP_KEY}0`,
      MADE_UP_KEY.toUpperCase(),
      OTHER_MADE_UP_KEY,
    ])
      expect(await isAccessKey(typed, MADE_UP_KEY)).toBe(false)
  })
})

describe("sessionCookie", () => {
  it("is out of reach of scripts and other sites, for the whole site, for thirty days", () => {
    expect(sessionCookie("v1.1.ab", true)).toBe(
      `${SESSION_COOKIE}=v1.1.ab; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure`
    )
  })

  it("leaves Secure out only when told to", () => {
    expect(sessionCookie("v1.1.ab", false)).toBe(
      `${SESSION_COOKIE}=v1.1.ab; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax`
    )
  })

  it("ends the session with an empty value that expires at once", () => {
    expect(sessionCookie("", true)).toBe(
      `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure`
    )
  })
})

describe("needsSecureCookie", () => {
  const request = (url: string, headers: Record<string, string> = {}) =>
    new Request(url, { headers })

  it("asks for Secure everywhere but plain http on a developer's own machine", () => {
    expect(needsSecureCookie(request("https://ktrader.example/api"))).toBe(true)
    expect(needsSecureCookie(request("https://localhost:3000/api"))).toBe(true)
    // Plain http to a real host: the cookie is not kept, so no session travels in the clear.
    expect(needsSecureCookie(request("http://ktrader.example/api"))).toBe(true)
    expect(needsSecureCookie(request("http://192.168.1.20:3000/api"))).toBe(
      true
    )
    for (const local of [
      "http://localhost:3000/api",
      "http://localhost/api",
      "http://127.0.0.1:3476/api",
      "http://[::1]:3000/api",
      "http://app.localhost:3000/api",
    ])
      expect(needsSecureCookie(request(local)), local).toBe(false)
  })

  it("goes by what the platform says about the request it passed on", () => {
    // Vercel hands the function an inner address and says how the visitor really came.
    expect(
      needsSecureCookie(
        request("http://localhost:3000/api", {
          "x-forwarded-proto": "https",
          "x-forwarded-host": "ktrader.example",
        })
      )
    ).toBe(true)
    expect(
      needsSecureCookie(
        request("http://localhost:3000/api", {
          "x-forwarded-host": "ktrader.example",
        })
      )
    ).toBe(true)
    expect(
      needsSecureCookie(
        request("http://localhost:3000/api", { "x-forwarded-proto": "https" })
      )
    ).toBe(true)
  })
})

describe("a member's session", () => {
  const WHO = { accountId: "tenant-a", userId: "user-a" }
  const made = (who = WHO, until = LATER) =>
    makeMemberSession(MADE_UP_KEY, who, until)

  it("says which tenant and which user, and is nobody else's", async () => {
    expect(await readSession(MADE_UP_KEY, await made(), NOW)).toEqual({
      who: "member",
      ...WHO,
      sinceTs: NOW,
    })
    const owners = await makeSession(MADE_UP_KEY, LATER)
    expect(await readSession(MADE_UP_KEY, owners, NOW)).toEqual({
      who: "owner",
      sinceTs: NOW,
    })
  })

  it("is never the owner's", async () => {
    expect(await verifySession(MADE_UP_KEY, await made(), NOW)).toBe(false)
    for (const who of [
      { ...WHO, accountId: "owner" },
      { ...WHO, userId: "owner" },
      { ...WHO, accountId: "a.b" },
      { ...WHO, userId: "" },
      { ...WHO, accountId: "a/../owner" },
    ])
      await expect(made(who), JSON.stringify(who)).rejects.toThrow()
  })

  it("is refused once it is over, or with any part changed", async () => {
    const session = await made()
    const [version = "", tenant = "", user = "", until = "", sign = ""] =
      session.split(".")
    const owners = (await makeSession(MADE_UP_KEY, LATER)).split(".")
    expect(await readSession(MADE_UP_KEY, session, LATER)).toBeNull()
    expect(await readSession(OTHER_MADE_UP_KEY, session, NOW)).toBeNull()
    for (const parts of [
      [version, "tenant-b", user, until, sign],
      [version, "owner", user, until, sign],
      [version, tenant, "user-b", until, sign],
      [version, tenant, "owner", until, sign],
      [version, tenant, user, String(LATER + 1), sign],
      [version, tenant, user, until, owners[2] ?? ""],
      ["v1", until, sign],
      ["v1", tenant, user, until, sign],
      [version, until, sign],
      [version, tenant, user, until, ""],
    ])
      expect(
        await readSession(MADE_UP_KEY, parts.join("."), NOW),
        parts.join(".")
      ).toBeNull()
  })
})

describe("carriesJobSecret", () => {
  const settings = { CRON_SECRET: MADE_UP_JOB_SECRET }

  it("accepts the secret the way Vercel sends it", async () => {
    expect(
      await carriesJobSecret(`Bearer ${MADE_UP_JOB_SECRET}`, settings)
    ).toBe(true)
  })

  it("refuses anything else", async () => {
    for (const header of [
      null,
      "",
      MADE_UP_JOB_SECRET,
      `bearer ${MADE_UP_JOB_SECRET}`,
      `Bearer ${MADE_UP_JOB_SECRET}x`,
      "Bearer ",
    ])
      expect(await carriesJobSecret(header, settings)).toBe(false)
  })

  it("lets nobody in when no secret is set", async () => {
    for (const none of [{}, { CRON_SECRET: "" }, { CRON_SECRET: "  " }])
      for (const header of [null, "", "Bearer ", "Bearer undefined"])
        expect(await carriesJobSecret(header, none)).toBe(false)
  })
})
