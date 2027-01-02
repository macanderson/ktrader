import { describe, expect, it } from "vitest"

import { SESSION_MS } from "../owner/session"
import { fakeStorage } from "./testing"
import {
  accountCookie,
  accountHere,
  accountIn,
  chatKey,
  keepOnly,
  settingsKey,
  unsavedKey,
} from "./who"

describe("the account's cookie", () => {
  it("is read back from what a page sees", () => {
    const line = accountCookie("owner", true)
    expect(line).toBe(
      "ktrader-account=owner; Path=/; Max-Age=34560000; SameSite=Lax; Secure"
    )
    expect(accountIn(`theme=dark; ${line.split(";")[0]}; other=1`)).toBe(
      "owner"
    )
  })

  it("outlasts the session, whose end is not signing out", () => {
    const [, seconds] = /Max-Age=(\d+)/.exec(accountCookie("owner", true)) ?? []
    expect(Number(seconds) * 1_000).toBeGreaterThan(SESSION_MS)
  })

  it("ends with an empty value, and then names nobody", () => {
    expect(accountCookie("", false)).toBe(
      "ktrader-account=; Path=/; Max-Age=0; SameSite=Lax"
    )
    expect(accountIn("ktrader-account=")).toBeNull()
  })

  it.each(["", "other=owner", "ktrader-account", "ktrader-account=a b/c"])(
    "names nobody in %j",
    (cookies) => {
      expect(accountIn(cookies)).toBeNull()
    }
  )

  it("never puts an id into the cookie that would change its meaning", () => {
    expect(accountCookie("a; Domain=elsewhere.test", true)).toContain(
      "ktrader-account=; "
    )
  })

  it("names nobody on the server", () => {
    expect(accountHere()).toBeNull()
  })
})

describe("whose settings the browser holds", () => {
  const two = () =>
    new Map([
      [settingsKey("a"), "settings of a"],
      [unsavedKey("a"), "unsaved of a"],
      [settingsKey("b"), "settings of b"],
      ["theme", "dark"],
    ])

  it("keeps those of the account that is signed in, and nobody else's", () => {
    const kept = two()
    keepOnly(fakeStorage(kept), "b")
    expect([...kept]).toEqual([
      [settingsKey("b"), "settings of b"],
      ["theme", "dark"],
    ])
  })

  it("keeps the conversation of a tab for its own account alone", () => {
    const kept = new Map([
      [chatKey("a"), "what a said"],
      [chatKey("b"), "what b said"],
    ])
    keepOnly(fakeStorage(kept), "b")
    expect([...kept]).toEqual([[chatKey("b"), "what b said"]])
    // From before there were accounts: it was the owner's.
    const before = () => new Map([["ktrader-agent", "an old talk"]])
    for (const [account, left] of [
      ["owner", [[chatKey("owner"), "an old talk"]]],
      ["b", []],
    ] as const) {
      const old = before()
      keepOnly(fakeStorage(old), account)
      expect([...old]).toEqual(left)
    }
  })

  it("keeps nobody's after signing out", () => {
    const kept = two()
    keepOnly(fakeStorage(kept), null)
    expect([...kept]).toEqual([["theme", "dark"]])
  })
})

describe("settings from before there were accounts", () => {
  const before = () =>
    new Map([
      ["ktrader.settings", "old settings"],
      ["ktrader.settings.unsaved", "old unsaved"],
    ])

  it("move to the first account, once", () => {
    const kept = before()
    keepOnly(fakeStorage(kept), "owner")
    expect([...kept]).toEqual([
      [settingsKey("owner"), "old settings"],
      [unsavedKey("owner"), "old unsaved"],
    ])
    // What comes back under the old name later does not replace anything.
    kept.set("ktrader.settings", "older still")
    keepOnly(fakeStorage(kept), "owner")
    expect(kept.get(settingsKey("owner"))).toBe("old settings")
    expect(kept.has("ktrader.settings")).toBe(false)
  })

  it("never reach another account", () => {
    const kept = before()
    keepOnly(fakeStorage(kept), "somebody-else")
    expect([...kept]).toEqual([])
  })

  it("wait on the sign-in page until somebody signs in", () => {
    const kept = before()
    keepOnly(fakeStorage(kept), null)
    expect(kept).toEqual(before())
  })
})
