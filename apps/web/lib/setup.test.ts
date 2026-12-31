import { describe, expect, it } from "vitest"

import { missingSettings } from "./setup"

const ids = (settings: Record<string, string | undefined>) =>
  missingSettings(settings).map((setting) => setting.id)

const EVERYTHING = {
  KALSHI_API_KEY_ID: "id",
  KALSHI_PRIVATE_KEY: "key",
  DATABASE_URL: "url",
  BLOB_STORE_ID: "store",
  CRON_SECRET: "secret",
}

describe("missingSettings", () => {
  it("lists everything on a bare deployment and nothing on a complete one", () => {
    expect(ids({})).toEqual(["prices", "journal", "storage", "jobs"])
    expect(ids(EVERYTHING)).toEqual([])
  })

  it("needs both halves of the Kalshi key", () => {
    expect(ids({ ...EVERYTHING, KALSHI_PRIVATE_KEY: undefined })).toEqual([
      "prices",
    ])
    expect(ids({ ...EVERYTHING, KALSHI_API_KEY_ID: "  " })).toEqual(["prices"])
  })

  it("accepts either way of signing in to the file storage", () => {
    const token = {
      ...EVERYTHING,
      BLOB_STORE_ID: undefined,
      BLOB_READ_WRITE_TOKEN: "token",
    }
    expect(ids(token)).toEqual([])
  })

  it("accepts a bucket in S3 as file storage, together with its region", () => {
    const bucket = {
      ...EVERYTHING,
      BLOB_STORE_ID: undefined,
      DOCUMENTS_BUCKET: "bucket",
    }
    expect(ids(bucket)).toEqual(["storage"])
    expect(ids({ ...bucket, AWS_REGION: "us-east-2" })).toEqual([])
  })

  it("never hands a value on", () => {
    const secret = "do-not-show-me"
    const missing = missingSettings({
      KALSHI_API_KEY_ID: secret,
      BLOB_STORE_ID: "",
    })
    expect(JSON.stringify(missing)).not.toContain(secret)
  })

  it("can be asked about some settings only", () => {
    expect(missingSettings({}, ["jobs"]).map(({ id }) => id)).toEqual(["jobs"])
  })
})
