import { describe, expect, it } from "vitest"

import type { Lock } from "./lock"
import {
  ACCESS_KEY_NAME,
  howToUnlock,
  lockOf,
  noKey,
  refusalFor,
  SHORTEST_KEY,
  SIGNED_OUT,
  VERCEL_SIGNS,
} from "./lock"
import { MADE_UP_KEY } from "./testing"

const OPEN: Lock = { state: "open" }
const LOCKED: Lock = { state: "locked", key: MADE_UP_KEY }
const SHUT: Lock = { state: "no_key", onVercel: false }
const SHUT_ON_VERCEL: Lock = { state: "no_key", onVercel: true }

const KEY = { OWNER_ACCESS_KEY: MADE_UP_KEY }
const SHORT = { OWNER_ACCESS_KEY: "k".repeat(SHORTEST_KEY - 1) }
const OFF = { OWNER_LOCK: "off" }
const BUILDS = [false, true]

/** What Vercel may leave behind: each sign alone, all together, and a value as it looks there. */
const ON_VERCEL: Record<string, string>[] = [
  ...VERCEL_SIGNS.map((name) => ({ [name]: "1" })),
  { VERCEL: "1", VERCEL_ENV: "production", VERCEL_URL: "ktrader.vercel.app" },
  { VERCEL_ENV: "preview" },
  { VERCEL_REGION: "iad1" },
  { VERCEL_DEPLOYMENT_ID: "dpl_made_up" },
  // With "Automatically expose System Environment Variables" off there is no VERCEL, but the region is still there.
  { VERCEL: "", VERCEL_REGION: "iad1" },
]

/** Values of OWNER_LOCK that are not exactly "off". */
const NOT_OFF = ["", "on", "OFF", "Off", " off", "off ", "0", "false", "no"]

describe("lockOf: a key of 32 characters or more", () => {
  it("always locks, whatever else is set", () => {
    const shortest = "k".repeat(SHORTEST_KEY)
    for (const isProduction of BUILDS)
      for (const more of [{}, OFF, ...ON_VERCEL, { ...OFF, VERCEL: "1" }]) {
        expect(lockOf({ ...KEY, ...more }, isProduction)).toEqual(LOCKED)
        expect(
          lockOf({ OWNER_ACCESS_KEY: shortest, ...more }, isProduction)
        ).toEqual({ state: "locked", key: shortest })
      }
  })

  it("cannot be overridden by OWNER_LOCK=off", () => {
    for (const isProduction of BUILDS)
      expect(lockOf({ ...KEY, ...OFF }, isProduction)).toEqual(LOCKED)
  })

  it("is taken without the spaces and line ends around it", () => {
    expect(lockOf({ OWNER_ACCESS_KEY: `  ${MADE_UP_KEY}\n` }, true)).toEqual(
      LOCKED
    )
  })
})

describe("lockOf: no key", () => {
  const NONE = [{}, { OWNER_ACCESS_KEY: "" }, { OWNER_ACCESS_KEY: "  \n" }]

  it("is open when the code was not built for production: next dev and the unit tests", () => {
    for (const none of NONE) {
      expect(lockOf(none, false)).toEqual(OPEN)
      expect(lockOf({ ...none, ...OFF }, false)).toEqual(OPEN)
      for (const value of NOT_OFF)
        expect(lockOf({ ...none, OWNER_LOCK: value }, false)).toEqual(OPEN)
    }
  })

  it("is shut for everybody on a production build, wherever it runs", () => {
    for (const none of NONE) expect(lockOf(none, true)).toEqual(SHUT)
  })

  it("is open on a production build that says OWNER_LOCK=off", () => {
    for (const none of NONE)
      expect(lockOf({ ...none, ...OFF }, true)).toEqual(OPEN)
  })

  it("is not opened by any other value of OWNER_LOCK", () => {
    for (const value of NOT_OFF)
      expect(
        lockOf({ OWNER_LOCK: value }, true),
        JSON.stringify(value)
      ).toEqual(SHUT)
  })

  it("is shut for everybody with any sign of Vercel, also when not built for production", () => {
    for (const none of NONE)
      for (const signs of ON_VERCEL)
        for (const isProduction of BUILDS)
          expect(
            lockOf({ ...none, ...signs }, isProduction),
            JSON.stringify(signs)
          ).toEqual(SHUT_ON_VERCEL)
  })

  it("cannot be opened on Vercel by OWNER_LOCK=off", () => {
    for (const signs of ON_VERCEL)
      for (const isProduction of BUILDS)
        expect(
          lockOf({ ...signs, ...OFF }, isProduction),
          JSON.stringify(signs)
        ).toEqual(SHUT_ON_VERCEL)
  })

  it("does not take an empty setting for a sign of Vercel", () => {
    const empty = Object.fromEntries(VERCEL_SIGNS.map((name) => [name, ""]))
    const blank = Object.fromEntries(VERCEL_SIGNS.map((name) => [name, "  "]))
    for (const none of [empty, blank]) {
      expect(lockOf(none, false)).toEqual(OPEN)
      expect(lockOf({ ...none, ...OFF }, true)).toEqual(OPEN)
      expect(lockOf(none, true)).toEqual(SHUT)
    }
  })

  it("does not take a setting that only looks like one of Vercel's for a sign", () => {
    expect(
      lockOf({ VERCEL_BLOB_RETRIES: "0", NOT_VERCEL: "1" }, false)
    ).toEqual(OPEN)
  })
})

describe("lockOf: a key that is too short", () => {
  it("is never used, and never leaves the app open", () => {
    for (const isProduction of BUILDS) {
      expect(lockOf(SHORT, isProduction)).toEqual(SHUT)
      expect(lockOf({ ...SHORT, ...OFF }, isProduction)).toEqual(SHUT)
      for (const signs of ON_VERCEL)
        expect(lockOf({ ...SHORT, ...signs, ...OFF }, isProduction)).toEqual(
          SHUT_ON_VERCEL
        )
    }
  })

  it("does not get longer by spaces", () => {
    expect(
      lockOf({ OWNER_ACCESS_KEY: `${SHORT.OWNER_ACCESS_KEY}   ` }, false)
    ).toEqual(SHUT)
  })
})

describe("lockOf: every combination", () => {
  it("is open only without a key, without a sign of Vercel, and off production or with OWNER_LOCK=off", () => {
    const keys = [undefined, "", "short", MADE_UP_KEY]
    const signs = [undefined, "", "1"]
    const switches = [undefined, "", "off", "on"]
    let tried = 0
    for (const key of keys)
      for (const vercel of signs)
        for (const region of signs)
          for (const lockOff of switches)
            for (const isProduction of BUILDS) {
              const settings = {
                OWNER_ACCESS_KEY: key,
                VERCEL: vercel,
                VERCEL_REGION: region,
                OWNER_LOCK: lockOff,
              }
              const onVercel = vercel === "1" || region === "1"
              const expected: Lock =
                key === MADE_UP_KEY
                  ? LOCKED
                  : key === "short" || onVercel
                    ? { state: "no_key", onVercel }
                    : isProduction && lockOff !== "off"
                      ? SHUT
                      : OPEN
              expect(
                lockOf(settings, isProduction),
                JSON.stringify({ ...settings, isProduction })
              ).toEqual(expected)
              tried += 1
            }
    expect(tried).toBe(4 * 3 * 3 * 4 * 2)
  })
})

describe("refusalFor", () => {
  it("lets everybody be the owner where there is no lock", () => {
    expect(refusalFor(OPEN, false)).toBeNull()
    expect(refusalFor(OPEN, true)).toBeNull()
  })

  it("asks for a session where there is a key", () => {
    expect(refusalFor(LOCKED, true)).toBeNull()
    expect(refusalFor(LOCKED, false)).toBe(SIGNED_OUT)
    expect(refusalFor({ state: "locked" }, false)).toBe(SIGNED_OUT)
  })

  it("refuses everybody where nobody can sign in, whatever they carry", () => {
    for (const hasSession of [false, true]) {
      expect(refusalFor(SHUT, hasSession)).toEqual(noKey(false))
      expect(refusalFor(SHUT_ON_VERCEL, hasSession)).toEqual(noKey(true))
    }
  })
})

describe("what to do about an app that nobody can sign in to", () => {
  it("on Vercel: the setting, where to add it, and that a new deployment is needed", () => {
    expect(howToUnlock(true)).toBe(
      "Set OWNER_ACCESS_KEY to a secret of at least 32 characters in the project's environment variables on Vercel, then deploy again. A setting only takes effect in a new deployment."
    )
    expect(noKey(true)).toEqual({
      reason: "locked",
      error: `ktrader is locked and nobody can sign in, because it has no access key. ${howToUnlock(true)}`,
    })
  })

  it("elsewhere: the setting, the server's environment, and a restart", () => {
    expect(howToUnlock(false)).toBe(
      "Set OWNER_ACCESS_KEY to a secret of at least 32 characters in the server's environment, then restart the server."
    )
    expect(noKey(false).reason).toBe("locked")
    expect(noKey(false).error).toContain(howToUnlock(false))
    expect(noKey(false).error).not.toContain("Vercel")
  })

  it("never names the switch that takes the lock off", () => {
    for (const onVercel of [false, true]) {
      expect(noKey(onVercel).error).toContain(ACCESS_KEY_NAME)
      expect(noKey(onVercel).error).not.toContain("OWNER_LOCK")
      expect(noKey(onVercel).error.toLowerCase()).not.toContain("off")
    }
    expect(SIGNED_OUT.error).toContain("Sign in again")
  })
})
