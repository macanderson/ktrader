import { describe, expect, it } from "vitest"

import { parseKey } from "../../open-hub"
import { BULK_PACE, QUICK_PACE } from "../kalshi"
import { keyProblemOf, recorderSecrets, SHIFT_PACE } from "./settings"

describe("the key of a shift", () => {
  it("is fine when it can sign", () => {
    expect(
      keyProblemOf({ credentials: { keyId: "id", privateKey: {} as never } })
    ).toBeNull()
  })

  it("is missing, in words that hold no part of it", () => {
    expect(keyProblemOf(parseKey(null))).toBe("There is no API key.")
    expect(keyProblemOf(parseKey({ keyId: "", privateKey: "" }))).toBe(
      "There is no API key."
    )
  })

  it("cannot be used when half of it is missing or it is not a key", () => {
    for (const saved of [
      { keyId: "an-id-nobody-may-see", privateKey: "" },
      { keyId: "an-id-nobody-may-see", privateKey: "not a key at all" },
    ]) {
      const problem = keyProblemOf(parseKey(saved))
      expect(problem).toBe(
        "The API key cannot be used. Copy its ID and the private key again."
      )
      expect(problem).not.toContain("nobody")
    }
  })
})

describe("what a recorder job never says", () => {
  it("is the value of every key, token, webhook and secret that is set", () => {
    expect(
      recorderSecrets({
        KALSHI_API_KEY_ID: "key-id",
        KALSHI_PRIVATE_KEY: "private",
        BLOB_READ_WRITE_TOKEN: "first",
        RECORDER_SECOND_BLOB_TOKEN: " second ",
        RECORDER_NOTIFY_URL: "https://hooks.example/abc",
        CRON_SECRET: "cron",
        RECORDER_FAMILIES: "KXBTC15M",
      })
    ).toEqual([
      "key-id",
      "private",
      "first",
      "second",
      "https://hooks.example/abc",
      "cron",
    ])
    expect(recorderSecrets({ CRON_SECRET: "" })).toEqual([])
  })
})

describe("the pace of the shifts' list reads", () => {
  it("lets a shift start at once and refills before the next one starts", () => {
    // Six families, read twice, at 100 tokens a list.
    expect(SHIFT_PACE.capacity).toBe(6 * 2 * 100)
    expect(SHIFT_PACE.capacity / SHIFT_PACE.perSecond).toBeLessThan(5 * 60)
  })

  it("stays below 40 tokens a second together with the jobs' own", () => {
    expect(SHIFT_PACE.perSecond).toBeLessThan(QUICK_PACE.perSecond)
    expect(SHIFT_PACE.perSecond).toBeLessThan(BULK_PACE.perSecond)
    expect(
      SHIFT_PACE.perSecond + QUICK_PACE.perSecond + BULK_PACE.perSecond
    ).toBeLessThan(40)
  })
})
