import { inspect } from "node:util"

import { describe, expect, it, vi } from "vitest"

import {
  can,
  environmentVault,
  getProfile,
  getViewer,
  type KeyHandle,
  type Viewer,
} from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const member: Viewer = { userId: "someone", role: "member" }

describe("getViewer and can", () => {
  it("give the one owner everything", async () => {
    const viewer = await getViewer()
    expect(viewer).toEqual(owner)
    for (const feature of [
      "live",
      "journal",
      "backtest",
      "practice_bot",
      "real_money",
      "system",
    ] as const)
      expect(can(viewer, feature)).toBe(true)
  })

  it("give anybody else nothing until the data may be shared", () => {
    for (const feature of ["live", "journal", "backtest"] as const)
      expect(can(member, feature)).toBe(false)
    expect(can(member, "practice_bot") || can(member, "real_money")).toBe(false)
    expect(can(member, "system")).toBe(false)
  })
})

it("getProfile says what to call the owner, apart from who they are", async () => {
  const viewer = await getViewer()
  expect(await getProfile(viewer)).toEqual({ name: "Mac Anderson" })
  // The viewer goes into every query and every log, so it holds no name.
  expect(JSON.stringify(viewer)).not.toContain("Mac")
})

describe("environmentVault", () => {
  const env = {
    KALSHI_API_KEY_ID: "made-up-id",
    KALSHI_PRIVATE_KEY: "made-up-secret",
    KALSHI_DEMO_PRIVATE_KEY: "half-a-pair",
    KALSHI_TRADE_API_KEY_ID: "",
  }

  it("lends a key to whoever holds the handle for it", async () => {
    const vault = environmentVault(env)
    const handle = await vault.find(owner, "read")
    expect(handle).toEqual({
      purpose: "read",
      vaultEntry: "env:KALSHI_API_KEY_ID",
    })
    const length =
      handle && (await vault.open(handle, (key) => key.keyId.length))
    expect(length).toBe(10)
    expect(
      handle &&
        (await vault.open(handle, ({ privateKey }) =>
          Promise.resolve(privateKey === "made-up-secret")
        ))
    ).toBe(true)
  })

  it("has nothing of the key in the handle, however it is printed", async () => {
    const handle = await environmentVault(env).find(owner, "read")
    const printed = [
      JSON.stringify(handle),
      inspect(handle, { showHidden: true, depth: null }),
      JSON.stringify(Object.getOwnPropertyDescriptors(handle ?? {})),
    ].join()
    expect(printed).toContain("read")
    expect(printed).not.toContain("made-up")
    expect(Object.isFrozen(handle)).toBe(true)
  })

  it("says when there is no key, and lets the user of half a pair find out what is missing", async () => {
    const vault = environmentVault(env)
    expect(await vault.find(owner, "trade")).toBe(null)
    expect(await environmentVault({}).find(owner, "read")).toBe(null)
    const half = await vault.find(owner, "demo")
    expect(half && (await vault.open(half, (key) => key))).toEqual({
      keyId: "",
      privateKey: "half-a-pair",
    })
  })

  it("has no keys for anybody but the owner", async () => {
    const vault = environmentVault(env)
    for (const purpose of ["read", "demo", "trade"] as const)
      expect(await vault.find(member, purpose)).toBe(null)
  })

  it("refuses a handle that was copied, sent around or made by hand", async () => {
    const vault = environmentVault(env)
    const real = await vault.find(owner, "read")
    const forged: KeyHandle[] = [
      { ...(real as KeyHandle) },
      JSON.parse(JSON.stringify(real)) as KeyHandle,
      { purpose: "trade", vaultEntry: "env:KALSHI_TRADE_API_KEY_ID" },
    ]
    const other = await environmentVault(env).find(owner, "read")
    for (const handle of [...forged, other as KeyHandle]) {
      const use = vi.fn()
      await expect(vault.open(handle, use)).rejects.toThrow("not found through")
      expect(use).not.toHaveBeenCalled()
    }
  })

  it("prints nothing, not even when using the key goes wrong", async () => {
    const prints = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) => vi.spyOn(console, method)
    )
    const vault = environmentVault(env)
    const handle = (await vault.find(owner, "read")) as KeyHandle
    await expect(
      vault.open(handle, () => {
        throw new Error("signing failed")
      })
    ).rejects.toThrow(/^signing failed$/)
    for (const print of prints) expect(print).not.toHaveBeenCalled()
  })
})
