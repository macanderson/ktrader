import { generateKeyPairSync } from "node:crypto"

import { afterEach, describe, expect, it } from "vitest"

import { ConfigError, readConfig } from "./config"
import type { Env } from "./config"
import { cleanFolders, tempFolder } from "./testing/files"

afterEach(cleanFolders)

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
const KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString()

const env = (change: Env = {}): Env => ({
  KALSHI_API_KEY_ID: "a1b2c3d4-0000-4000-8000-000000000001",
  KALSHI_PRIVATE_KEY: KEY,
  RECORDER_PRIMARY: `folder:${tempFolder()}`,
  RECORDER_SECOND_COPY: `folder:${tempFolder()}`,
  ...change,
})

const problemsOf = (change: Env): string => {
  try {
    readConfig(env(change))
  } catch (error) {
    if (error instanceof ConfigError) return error.message
    throw error
  }
  throw new Error("the settings were accepted")
}

describe("the recorder's settings", () => {
  it("need only a key and two places to store, and fill in the rest", () => {
    const config = readConfig(env())
    expect(config).toMatchObject({
      dataDir: "/var/lib/ktrader-recorder",
      families: [
        "KXBTC15M",
        "KXBTCD",
        "KXETH15M",
        "KXSOL15M",
        "KXXRP15M",
        "KXCRYPTOLEAD15M",
        "KXBTC5M",
        "KXDOGE15M",
        "KXHYPE15M",
        "KXZEC15M",
        "KXBNB15M",
        "KXNEAR15M",
        "KXGOLD15M",
        "KXSILVER15M",
        "KXWTI15M",
        "KXBRENT15M",
      ],
      extraFamilies: [],
      coins: ["BTC", "ETH", "SOL", "XRP"],
      indexIds: {
        BTC: "BRTI",
        ETH: "ETHUSD_RTI",
        SOL: "SOLUSD_RTI",
        XRP: "XRPUSD_RTI",
        DOGE: "DOGEUSD_RTI",
        HYPE: "HYPEUSD_RTI",
        ZEC: "ZECUSD_RTI",
        BNB: "BNBUSD_RTI",
        NEAR: "NEARUSD_RTI",
      },
      flushMs: 200,
      minFreeBytes: 1024 * 1024 * 1024,
      lowFreeBytes: 20_480 * 1024 * 1024,
      verifyMs: 300_000,
      nightlyUtcHour: 6,
      notifyUrl: null,
      notifyTopic: null,
      healthPort: 8787,
      restPerSecond: 30,
    })
    expect(config.primary.kind).toBe("folder")
    expect(config.second?.kind).toBe("folder")
    expect(config.credentials.keyId).toBe(
      "a1b2c3d4-0000-4000-8000-000000000001"
    )
  })

  it("take every setting from the environment", () => {
    const config = readConfig(
      env({
        RECORDER_DATA_DIR: "/data/recorder",
        RECORDER_SECOND_COPY: "none",
        RECORDER_FAMILIES: "KXBTC15M, KXBTCD,KXBTC15M",
        RECORDER_NIGHTLY_EXTRA_FAMILIES: "KXDOGE15M,KXBTCD",
        RECORDER_INDEX_IDS: "BTC=BRTI, ETH=ETHUSD_RTI",
        RECORDER_FLUSH_MS: "50",
        RECORDER_MIN_FREE_MB: "2048",
        RECORDER_LOW_FREE_MB: "4096",
        RECORDER_VERIFY_SECONDS: "0",
        RECORDER_NIGHTLY_UTC_HOUR: "9",
        RECORDER_NOTIFY_URL: "https://ntfy.sh",
        RECORDER_NOTIFY_TOPIC: "my-recorder",
        RECORDER_HEALTH_PORT: "0",
        RECORDER_REST_TOKENS_PER_SECOND: "10",
      })
    )
    expect(config).toMatchObject({
      dataDir: "/data/recorder",
      second: null,
      families: ["KXBTC15M", "KXBTCD"],
      // A family that is recorded live is not fetched a second time.
      extraFamilies: ["KXDOGE15M"],
      indexIds: { BTC: "BRTI", ETH: "ETHUSD_RTI" },
      flushMs: 50,
      minFreeBytes: 2048 * 1024 * 1024,
      lowFreeBytes: 4096 * 1024 * 1024,
      verifyMs: 0,
      nightlyUtcHour: 9,
      notifyUrl: "https://ntfy.sh",
      notifyTopic: "my-recorder",
      healthPort: 0,
      restPerSecond: 10,
    })
  })

  it("say from which hour on files are kept, and publish health where the web app can read it", () => {
    const local = readConfig(env())
    expect(local.copyFrom).toBeNull()
    expect(local.healthStore).toBeNull()
    const server = readConfig(
      env({
        RECORDER_PRIMARY: "blob",
        BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_abc_def",
        RECORDER_SECOND_COPY: "s3:my-bucket",
        AWS_REGION: "us-east-2",
        RECORDER_COPY_FROM: "2026-12-30T00",
      })
    )
    expect(server.copyFrom).toBe("2026-12-30T00")
    expect(server.healthStore).toBe(server.primary)
    expect(server.second?.kind).toBe("s3")
    for (const wrong of ["2026-12-30", "midnight", "2026-13-30T00"])
      expect(problemsOf({ RECORDER_COPY_FROM: wrong })).toContain(
        "Set it to an hour in UTC, such as 2026-12-30T00"
      )
  })

  it("keep the recordings in S3 only, and the health report where the web app reads it", () => {
    const change = {
      RECORDER_PRIMARY: "s3:my-bucket",
      RECORDER_SECOND_COPY: "none",
      AWS_REGION: "us-east-2",
    }
    const config = readConfig(
      env({
        ...change,
        RECORDER_HEALTH_STORE: "blob",
        BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_abc_def",
      })
    )
    expect(config.primary.kind).toBe("s3")
    expect(config.second).toBeNull()
    expect(config.healthStore?.kind).toBe("blob")
    expect(
      readConfig(env({ ...change, RECORDER_HEALTH_STORE: "none" })).healthStore
    ).toBeNull()
    expect(problemsOf({ ...change, RECORDER_HEALTH_STORE: "blob" })).toContain(
      'RECORDER_HEALTH_STORE is "blob", but BLOB_READ_WRITE_TOKEN is not set.'
    )
  })

  it("know which texts must never leave the machine", () => {
    const config = readConfig(
      env({
        RECORDER_NOTIFY_URL: "https://hooks.slack.com/services/T0/B0/token",
        BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_abc_def",
      })
    )
    expect(config.secrets).toEqual([
      "a1b2c3d4-0000-4000-8000-000000000001",
      "vercel_blob_rw_abc_def",
      "https://hooks.slack.com/services/T0/B0/token",
    ])
  })

  it("use the private Blob store when asked, and say so when its token is missing", () => {
    const config = readConfig(
      env({
        RECORDER_SECOND_COPY: "blob",
        BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_abc_def",
      })
    )
    expect(config.second).toMatchObject({ kind: "blob" })
    expect(config.second?.label).not.toContain("vercel_blob_rw")
    expect(problemsOf({ RECORDER_SECOND_COPY: "blob" })).toContain(
      "BLOB_READ_WRITE_TOKEN"
    )
  })
})

describe("settings that are wrong", () => {
  it("are refused when both copies would go to one place that is written in two ways", () => {
    const same = "name the same place"
    for (const [first, second] of [
      ["folder:/mnt/a", "folder:/mnt/a/"],
      ["folder:/mnt/a//", "folder:/mnt/./a"],
      ["s3:my-bucket", "s3:my-bucket/"],
      ["s3:my-bucket/hours/", "s3:my-bucket/hours"],
    ])
      expect(
        problemsOf({
          RECORDER_PRIMARY: first,
          RECORDER_SECOND_COPY: second,
          AWS_REGION: "us-east-2",
        })
      ).toContain(same)
    const apart = readConfig(
      env({
        RECORDER_PRIMARY: "s3:my-bucket/one",
        RECORDER_SECOND_COPY: "s3:my-bucket/two",
        AWS_REGION: "us-east-2",
      })
    )
    expect(apart.second?.label).toBe("S3 bucket my-bucket, folder two")
  })

  it("do not include a slash at the end of a folder: its files are listed by their names", async () => {
    const folder = tempFolder()
    const { primary } = readConfig(
      env({ RECORDER_PRIMARY: `folder:${folder}/` })
    )
    await primary.put("recordings/a.json", new Uint8Array([1]))
    expect(await primary.list("recordings/")).toEqual(["recordings/a.json"])
  })

  it("are all listed at once, each with what to set", () => {
    const message = problemsOf({
      KALSHI_API_KEY_ID: undefined,
      KALSHI_PRIVATE_KEY: undefined,
      RECORDER_PRIMARY: undefined,
      RECORDER_SECOND_COPY: undefined,
      RECORDER_FLUSH_MS: "soon",
      RECORDER_HEALTH_PORT: "99999",
    })
    expect(message.split("\n")).toEqual([
      "The recorder cannot start.",
      "- KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY are not set. Make a read-only API key in Kalshi's account settings and set both.",
      expect.stringContaining("RECORDER_PRIMARY is not set.") as string,
      expect.stringContaining("RECORDER_SECOND_COPY is not set.") as string,
      '- RECORDER_FLUSH_MS is "soon". Set it to a number from 10 to 5000, or leave it out for 200.',
      '- RECORDER_HEALTH_PORT is "99999". Set it to a number from 0 to 65535, or leave it out for 8787.',
    ])
  })

  it("never show the private key, even when it cannot be read", () => {
    const message = problemsOf({ KALSHI_PRIVATE_KEY: "not-a-key-but-secret" })
    expect(message).toContain(
      "- KALSHI_API_KEY_ID or KALSHI_PRIVATE_KEY cannot be used. The private key is not in the format Kalshi's key file uses. Paste the whole file."
    )
    expect(message).not.toContain("not-a-key-but-secret")
  })

  it.each([
    [
      { RECORDER_DATA_DIR: "data" },
      'RECORDER_DATA_DIR is "data". Set it to a full path, such as /var/lib/ktrader-recorder.',
    ],
    [
      { RECORDER_PRIMARY: "none" },
      'RECORDER_PRIMARY is "none". The recorder needs a place to keep its files: set it to "folder:/a/mounted/disk", to "blob" or to "s3:bucket/folder".',
    ],
    [
      {
        RECORDER_PRIMARY: "folder:/mnt/a",
        RECORDER_SECOND_COPY: "folder:/mnt/a",
      },
      "RECORDER_PRIMARY and RECORDER_SECOND_COPY name the same place, which would be one copy. Give the second copy a place of its own.",
    ],
    [
      { RECORDER_PRIMARY: "s3://bucket" },
      'RECORDER_PRIMARY is "s3://bucket", which is not a place to keep files. Set RECORDER_PRIMARY to "folder:/a/mounted/disk", to "blob" or to "s3:bucket/folder". The folder must be a full path.',
    ],
    [{ RECORDER_PRIMARY: "folder:relative/path" }, "RECORDER_PRIMARY"],
    [
      { RECORDER_FAMILIES: "KXBTC15M,kxbtcd-26" },
      'RECORDER_FAMILIES holds "kxbtcd-26", which is not the name of a contract family. Write names such as KXBTC15M, with commas between them.',
    ],
    [
      { RECORDER_FAMILIES: " " },
      "RECORDER_FAMILIES is empty. Leave it out to record the usual families.",
    ],
    [
      { RECORDER_INDEX_IDS: "BTC=BRTI,TON=TONUSD_RTI" },
      'RECORDER_INDEX_IDS holds "TON=TONUSD_RTI". Write it like BTC=BRTI,ETH=ETHUSD_RTI with the coins BTC, ETH, SOL, XRP, DOGE, HYPE, ZEC, BNB, NEAR.',
    ],
    [
      { RECORDER_NOTIFY_URL: "slack" },
      "RECORDER_NOTIFY_URL is not a web address. Set it to the webhook that should get the nightly line, or leave it out.",
    ],
    [
      { RECORDER_REST_TOKENS_PER_SECOND: "200" },
      'RECORDER_REST_TOKENS_PER_SECOND is "200". Set it to a number from 5 to 40, or leave it out for 30.',
    ],
    [
      { RECORDER_NIGHTLY_UTC_HOUR: "24" },
      'RECORDER_NIGHTLY_UTC_HOUR is "24". Set it to a number from 0 to 23, or leave it out for 6.',
    ],
  ])("%o is refused", (change, problem) => {
    expect(problemsOf(change)).toContain(problem)
  })

  it.each(["Gemini", "crypto.com", "BULLISH"])(
    "a setting that names %s is refused",
    (name) => {
      expect(
        problemsOf({ RECORDER_NOTIFY_TOPIC: `prices-from-${name}` })
      ).toContain(
        `RECORDER_NOTIFY_TOPIC names ${name.toLowerCase()}, which must never be recorded. Remove it.`
      )
    }
  )
})
