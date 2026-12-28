import { generateKeyPairSync } from "node:crypto"

import { describe, expect, it } from "vitest"

import { ConfigError, readConfig } from "./config"
import type { Env } from "./config"

/** Keys of this test run only. They open nothing. */
const ed25519 = generateKeyPairSync("ed25519")
const pem = ed25519.publicKey.export({ type: "spki", format: "pem" }).toString()

const COMPLETE: Env = {
  DATABASE_URL: "postgresql://ktrader:secret@localhost/ktrader",
  VALKEY_URL: "rediss://cache.example:6379",
  VALKEY_AUTH_TOKEN: "secret",
  STREAM_TOKEN_PUBLIC_KEY: pem,
}
/** The settings that the list complains about, and the whole text. */
const problemsOf = (env: Env): { names: string[]; text: string } => {
  try {
    readConfig(env)
    return { names: [], text: "" }
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error
    const names = [...error.message.matchAll(/^- (\w+)/gm)]
    return { names: names.map(([, name = ""]) => name), text: error.message }
  }
}

describe("the stream's settings", () => {
  it("are complete without a port", () => {
    const config = readConfig(COMPLETE)
    expect(config.port).toBe(8_080)
    expect(config.tokenKey.type).toBe("public")
    expect(readConfig({ ...COMPLETE, STREAM_PORT: "9000" }).port).toBe(9_000)
  })

  it("lists everything that is missing at once", () => {
    expect(problemsOf({ STREAM_PORT: "door" }).names).toEqual([
      "DATABASE_URL",
      "VALKEY_URL",
      "VALKEY_AUTH_TOKEN",
      "STREAM_TOKEN_PUBLIC_KEY",
      "STREAM_PORT",
    ])
  })

  it("reads a key whose line breaks were written as text", () => {
    const STREAM_TOKEN_PUBLIC_KEY = pem.replaceAll("\n", "\\n")
    expect(problemsOf({ ...COMPLETE, STREAM_TOKEN_PUBLIC_KEY }).names).toEqual(
      []
    )
  })

  it("refuses a private key, another kind of key and nonsense", () => {
    const withKey = (STREAM_TOKEN_PUBLIC_KEY: string): string =>
      problemsOf({ ...COMPLETE, STREAM_TOKEN_PUBLIC_KEY }).text
    const secret = ed25519.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString()
    expect(withKey(secret)).toContain("holds a private key")
    const elliptic = generateKeyPairSync("ec", { namedCurve: "P-256" })
      .publicKey.export({ type: "spki", format: "pem" })
      .toString()
    expect(withKey(elliptic)).toContain("is not an Ed25519 key")
    expect(withKey("hello")).toContain("could not be read")
  })

  it("never shows a password", () => {
    const { names, text } = problemsOf({
      ...COMPLETE,
      DATABASE_URL: "mysql://ktrader:secret@localhost/ktrader",
      VALKEY_URL: "rediss://stream:secret@cache.example:6379",
    })
    expect(names).toEqual(["DATABASE_URL", "VALKEY_URL"])
    expect(text).not.toContain("secret")
  })
})
