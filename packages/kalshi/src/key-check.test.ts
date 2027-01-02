import { constants, generateKeyPairSync, verify } from "node:crypto"
import { describe, expect, it, vi } from "vitest"

import { canTrade, checkKey } from "./key-check"

// Made for this run alone. They open nothing.
const ed = generateKeyPairSync("ed25519")
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 })
const keyId = "1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d"
const key = { keyId, privateKey: ed.privateKey }

const answers = (status: number, body: unknown) =>
  vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body, { status })))
const refusal = (code: string, details?: string) => ({
  error: { code, message: code, details, service: "sample" },
})
const mine = (scopes: string[], more = {}) => ({
  api_keys: [
    { api_key_id: "another", name: "Other", scopes: ["read", "write"] },
    { api_key_id: keyId, name: "Mine", scopes, ...more },
  ],
})

describe("the check of a key", () => {
  it.each([
    ["Ed25519", ed],
    ["RSA", rsa],
  ])(
    "asks one question that changes nothing, signed with %s",
    async (_, { publicKey, privateKey }) => {
      const ask = answers(200, mine(["read"]))
      await checkKey({ keyId, privateKey }, ask)
      expect(ask).toHaveBeenCalledOnce()
      const [url, init] = ask.mock.calls[0] ?? []
      expect(url).toEqual(
        new URL("https://external-api-read.kalshi.com/trade-api/v2/api_keys")
      )
      expect(init?.method ?? "GET").toBe("GET")
      expect(init?.body).toBeUndefined()
      const headers = init?.headers as Record<string, string>
      expect(headers["KALSHI-ACCESS-KEY"]).toBe(keyId)
      const signed = Buffer.from(
        `${headers["KALSHI-ACCESS-TIMESTAMP"] ?? ""}GET/trade-api/v2/api_keys`
      )
      const signature = Buffer.from(
        headers["KALSHI-ACCESS-SIGNATURE"] ?? "",
        "base64"
      )
      expect(
        publicKey.asymmetricKeyType === "ed25519"
          ? verify(null, signed, publicKey, signature)
          : verify(
              "sha256",
              signed,
              {
                key: publicKey,
                padding: constants.RSA_PKCS1_PSS_PADDING,
                saltLength: 32,
              },
              signature
            )
      ).toBe(true)
    }
  )

  it("tells what this key may do, and nothing of another key", async () => {
    expect(await checkKey(key, answers(200, mine(["read"])))).toEqual({
      outcome: "works",
      scopes: ["read"],
      subaccount: null,
    })
    expect(
      await checkKey(
        key,
        answers(200, mine(["read", "write::trade"], { subaccount: 3 }))
      )
    ).toEqual({
      outcome: "works",
      scopes: ["read", "write::trade"],
      subaccount: 3,
    })
    expect(canTrade(["read"])).toBe(false)
    expect(canTrade(["read", "write::transfer"])).toBe(false)
    expect(canTrade(["read", "write::trade"])).toBe(true)
    expect(canTrade(["read", "write"])).toBe(true)
  })

  it.each([
    [401, refusal("authentication_error", "NOT_FOUND"), "does not know"],
    [401, refusal("authentication_error", "INVALID_PARAMETER"), "no API key"],
    [
      401,
      refusal("authentication_error", "INCORRECT_API_KEY_SIGNATURE"),
      "does not belong to this API key ID",
    ],
    [401, refusal("authentication_error", "PERMISSION_DENIED"), "addresses"],
    [401, refusal("authentication_error", "SOMETHING_NEW"), "refused this key"],
    [401, refusal("authentication_error"), "refused this key"],
    [403, refusal("insufficient_scope"), "may not read"],
  ])("knows a refusal: %i %o", async (status, body, words) => {
    expect(await checkKey(key, answers(status, body))).toEqual({
      outcome: "refused",
      why: expect.stringContaining(words) as string,
    })
  })

  const AWAY = "Kalshi could not be reached"
  it.each<[string, typeof fetch, string?]>([
    ["cannot be reached", () => Promise.reject(new TypeError("fetch failed"))],
    [
      "does not answer in time",
      () => Promise.reject(new DOMException("late", "TimeoutError")),
    ],
    [
      "sends a page",
      () => Promise.resolve(new Response("<html>", { status: 502 })),
    ],
    ["asks for patience", answers(429, refusal("too_many_requests"))],
    [
      "cannot look a key up",
      answers(503, refusal("authentication_error", "INTERNAL")),
    ],
    [
      "leaves the key out of its list",
      answers(200, { api_keys: [] }),
      "its answer",
    ],
    ["says something else", answers(200, { hello: "there" }), "its answer"],
    ["bars the whole server", answers(403, refusal("forbidden"))],
    [
      "finds our clock off",
      answers(401, refusal("header_timestamp_expired")),
      "clock",
    ],
  ])(
    "calls a key neither wrong nor good when Kalshi %s",
    async (_, ask, words = AWAY) => {
      const said = await checkKey(key, ask)
      expect(said).toEqual({
        outcome: "unsure",
        why: expect.stringContaining(words) as string,
      })
      expect(said).toMatchObject({
        why: expect.stringContaining(
          "That does not mean that your key is wrong."
        ) as string,
      })
    }
  )
})
