import { describe, expect, it } from "vitest"

import {
  ACCESS_KEY_NAME,
  HOW_TO_UNLOCK,
  lockOf,
  NO_KEY,
  refusalFor,
  SHORTEST_KEY,
  SIGNED_OUT,
} from "./lock"
import { MADE_UP_KEY } from "./testing"

describe("lockOf", () => {
  it("is open on a developer's machine without a key", () => {
    expect(lockOf({}, false)).toEqual({ state: "open" })
    expect(lockOf({ OWNER_ACCESS_KEY: "" }, false)).toEqual({ state: "open" })
    expect(lockOf({ OWNER_ACCESS_KEY: "   \n" }, false)).toEqual({
      state: "open",
    })
  })

  it("is locked with a key of 32 characters or more, wherever it runs", () => {
    const shortest = "k".repeat(SHORTEST_KEY)
    for (const onVercel of [false, true]) {
      expect(lockOf({ OWNER_ACCESS_KEY: MADE_UP_KEY }, onVercel)).toEqual({
        state: "locked",
        key: MADE_UP_KEY,
      })
      expect(lockOf({ OWNER_ACCESS_KEY: shortest }, onVercel)).toEqual({
        state: "locked",
        key: shortest,
      })
    }
  })

  it("takes the key without the spaces and line ends around it", () => {
    expect(lockOf({ OWNER_ACCESS_KEY: `  ${MADE_UP_KEY}\n` }, true)).toEqual({
      state: "locked",
      key: MADE_UP_KEY,
    })
  })

  it("is shut for everybody on Vercel without a key", () => {
    expect(lockOf({}, true)).toEqual({ state: "no_key" })
    expect(lockOf({ OWNER_ACCESS_KEY: "" }, true)).toEqual({ state: "no_key" })
  })

  it("never uses a key that is too short, and never opens because of one", () => {
    const short = "k".repeat(SHORTEST_KEY - 1)
    for (const onVercel of [false, true])
      expect(lockOf({ OWNER_ACCESS_KEY: short }, onVercel)).toEqual({
        state: "no_key",
      })
    // Spaces do not make a key longer.
    expect(lockOf({ OWNER_ACCESS_KEY: `${short}   ` }, false)).toEqual({
      state: "no_key",
    })
  })
})

describe("refusalFor", () => {
  it("lets everybody be the owner where there is no lock", () => {
    expect(refusalFor("open", false)).toBeNull()
    expect(refusalFor("open", true)).toBeNull()
  })

  it("asks for a session where there is a key", () => {
    expect(refusalFor("locked", true)).toBeNull()
    expect(refusalFor("locked", false)).toBe(SIGNED_OUT)
  })

  it("refuses everybody where nobody can sign in, whatever they carry", () => {
    expect(refusalFor("no_key", false)).toBe(NO_KEY)
    expect(refusalFor("no_key", true)).toBe(NO_KEY)
  })

  it("says what to set, where, and that a new deployment is needed", () => {
    expect(NO_KEY.reason).toBe("locked")
    expect(NO_KEY.error).toContain(HOW_TO_UNLOCK)
    expect(HOW_TO_UNLOCK).toContain(ACCESS_KEY_NAME)
    expect(HOW_TO_UNLOCK).toContain("at least 32 characters")
    expect(HOW_TO_UNLOCK).toContain("on Vercel")
    expect(HOW_TO_UNLOCK).toContain("deploy again")
    expect(SIGNED_OUT.error).toContain("Sign in again")
  })
})
