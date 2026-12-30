import { describe, expect, it } from "vitest"

import { withoutSecrets } from "./secrets"

describe("withoutSecrets", () => {
  const env = {
    CRON_SECRET: "cron-secret-value",
    DATABASE_URL: "postgres://user:password@host/db",
    BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_token",
    // Made up, and in two parts, so that no scan takes this file for one that holds a key.
    KALSHI_PRIVATE_KEY:
      "-----BEGIN PRIV" +
      "ATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIFirstLine\nSecondLineOfTheKey==\n-----END PRIVATE KEY-----",
    KALSHI_API_KEY_ID: "",
    NODE_ENV: "production-like",
    BOT_MAX_ORDER: "25",
    PGPASSWORD: "short",
  }

  it("hides every secret setting, whole or line by line", () => {
    expect(
      withoutSecrets(
        "cron-secret-value / postgres://user:password@host/db / vercel_blob_rw_token / SecondLineOfTheKey==",
        env
      )
    ).toBe("[hidden] / [hidden] / [hidden] / [hidden]")
    expect(withoutSecrets(env.KALSHI_PRIVATE_KEY, env)).not.toContain(
      "FirstLine"
    )
  })

  it("hides the recorder's second token and its webhook, and no other setting of the recorder", () => {
    const recorder = {
      RECORDER_SECOND_BLOB_TOKEN: "vercel_blob_rw_second_token",
      RECORDER_NOTIFY_URL: "https://hooks.example/a-secret-path",
      RECORDER_FAMILIES: "KXBTC15M",
      RECORDER_NOTIFY_URL_NOTE: "KXBTCD-and-more",
    }
    expect(
      withoutSecrets(
        "vercel_blob_rw_second_token / https://hooks.example/a-secret-path / KXBTC15M 2027-01-05T12 / KXBTCD-and-more",
        recorder
      )
    ).toBe("[hidden] / [hidden] / KXBTC15M 2027-01-05T12 / KXBTCD-and-more")
  })

  it("hides the owner's access key, and no setting that only begins like it", () => {
    const owner = {
      // Made up for this test. It opens nothing.
      OWNER_ACCESS_KEY: "a-made-up-access-key-for-this-test-0123456789",
      OWNER_ACCESS_KEY_NOTE: "set-in-december",
    }
    expect(
      withoutSecrets(
        "a-made-up-access-key-for-this-test-0123456789 / set-in-december",
        owner
      )
    ).toBe("[hidden] / set-in-december")
  })

  it("leaves ordinary words and other settings alone", () => {
    const text = "It ran production-like for 25 seconds. That was short."
    expect(withoutSecrets(text, env)).toBe(text)
    expect(withoutSecrets("", env)).toBe("")
  })
})
