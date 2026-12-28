import { generateKeyPairSync } from "node:crypto"

import { describe, expect, it } from "vitest"

import { ConfigError, readConfig } from "./config"
import type { Env } from "./config"

/** A key of this test run only. It opens nothing. */
const privateKey = generateKeyPairSync("ed25519")
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString()

const COMPLETE: Env = {
  DATABASE_URL: "postgresql://ktrader:secret@localhost/ktrader",
  VALKEY_URL: "rediss://cache.example:6379",
  VALKEY_AUTH_TOKEN: "secret",
  KALSHI_API_KEY_ID: "a-key",
  KALSHI_PRIVATE_KEY: privateKey,
  CONTRACT_PACKAGES: "@ktrader/contracts/sample",
}
/** The settings that the list complains about, and the whole text. */
const problemsOf = async (
  env: Env
): Promise<{ names: string[]; text: string }> => {
  try {
    await readConfig(env)
    return { names: [], text: "" }
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error
    const names = [...error.message.matchAll(/^- (\w+)/gm)]
    return { names: names.map(([, name = ""]) => name), text: error.message }
  }
}

describe("the engine's settings", () => {
  it("are complete with the sample package", async () => {
    const { registry, credentials } = await readConfig(COMPLETE)
    expect(registry.contractType("sample-btc-15m")).not.toBeNull()
    expect(credentials.keyId).toBe("a-key")
  })

  it("lists everything that is missing at once", async () => {
    expect((await problemsOf({})).names).toEqual([
      "DATABASE_URL",
      "VALKEY_URL",
      "VALKEY_AUTH_TOKEN",
      "KALSHI_API_KEY_ID",
      "CONTRACT_PACKAGES",
    ])
  })

  it("does not start without a package that it names", async () => {
    const CONTRACT_PACKAGES = "@ktrader/contracts/sample,@ktrader/not-there"
    const { names, text } = await problemsOf({ ...COMPLETE, CONTRACT_PACKAGES })
    expect(names).toEqual(["CONTRACT_PACKAGES"])
    expect(text).toContain("@ktrader/not-there, which is not installed here")
  })

  it("never shows a password or a key", async () => {
    const { names, text } = await problemsOf({
      ...COMPLETE,
      DATABASE_URL: "mysql://ktrader:secret@localhost/ktrader",
      VALKEY_URL: "rediss://engine:secret@cache.example:6379",
      KALSHI_PRIVATE_KEY: "secret",
    })
    expect(names).toEqual(["DATABASE_URL", "VALKEY_URL", "KALSHI_API_KEY_ID"])
    expect(text).not.toContain("secret")
  })

  it("takes Valkey without encryption or a password on the same machine only", async () => {
    const at = async (VALKEY_URL: string): Promise<string[]> =>
      (await problemsOf({ ...COMPLETE, VALKEY_URL, VALKEY_AUTH_TOKEN: "" }))
        .names
    expect(await at("redis://localhost:6379")).toEqual([])
    expect(await at("redis://cache.example:6379")).toEqual([
      "VALKEY_URL",
      "VALKEY_AUTH_TOKEN",
    ])
    expect(await at("rediss://cache.example:6379")).toEqual([
      "VALKEY_AUTH_TOKEN",
    ])
  })
})
