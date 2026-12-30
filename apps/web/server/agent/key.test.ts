import { expect, it } from "vitest"

import { openKey, sealKey } from "./key"

// Made up for these tests. They open nothing.
const KEY = "sk-ant-made-up-0123456789"
const env = { OWNER_ACCESS_KEY: "a-made-up-access-key-of-32-letters" }
const OWNER = "owner https://api.anthropic.com"

const seal = (from: Record<string, string> = env) => {
  const sealed = sealKey(KEY, OWNER, { env: from, now: 5 })
  if (!sealed) throw new Error("It was not locked.")
  return sealed
}

it("opens what it locked, and shows nothing of the key", () => {
  const sealed = seal()
  expect(sealed).toMatchObject({ sealedWith: "OWNER_ACCESS_KEY", savedTs: 5 })
  expect(openKey(sealed, OWNER, env)).toBe(KEY)
  const stored = Buffer.from(sealed.sealed, "base64url").toString("latin1")
  expect(stored).not.toContain(KEY.slice(0, 6))
})

it("never locks the same key into the same text twice", () => {
  expect(seal().sealed).not.toBe(seal().sealed)
})

it("does not open for another account, for another address or after a change", () => {
  const sealed = seal()
  expect(openKey(sealed, "other https://api.anthropic.com", env)).toBeNull()
  expect(openKey(sealed, "owner https://api.example.com", env)).toBeNull()
  const bytes = Buffer.from(sealed.sealed, "base64url")
  bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1
  for (const broken of [bytes.toString("base64url"), "", "short"])
    expect(openKey({ ...sealed, sealed: broken }, OWNER, env)).toBeNull()
})

it("does not open once the secret has changed or is gone", () => {
  const sealed = seal()
  for (const other of [{ OWNER_ACCESS_KEY: "another-access-key" }, {}])
    expect(openKey(sealed, OWNER, other)).toBeNull()
})

it("takes the token of the agent's server when there is no access key, and nothing at all without both", () => {
  const token = { STELLA_TOKEN: "a-made-up-token-for-the-engine" }
  const sealed = seal(token)
  expect(sealed.sealedWith).toBe("STELLA_TOKEN")
  // An access key that is set later does not take the key away.
  expect(openKey(sealed, OWNER, { ...token, ...env })).toBe(KEY)
  expect(sealKey(KEY, OWNER, { env: {}, now: 5 })).toBeNull()
})

it("does not take a name out of the document for a secret", () => {
  const sealed = { ...seal(), sealedWith: "NODE_ENV" }
  expect(openKey(sealed, OWNER, { ...env, NODE_ENV: "test" })).toBeNull()
})
