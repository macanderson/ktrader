import { describe, expect, it } from "vitest"

import { ConfigError } from "./config"
import { openLastingDocuments } from "./lasting-documents"

const BUCKET = { DOCUMENTS_BUCKET: "my-bucket", AWS_REGION: "us-east-2" }
const BLOB = { BLOB_READ_WRITE_TOKEN: "a-token" }

describe("the store of the bot's programs", () => {
  it("is the Blob store with its token, as before there was a bucket", () => {
    const server = { NODE_ENV: "production", ...BLOB }
    expect(openLastingDocuments(server).kind).toBe("blob")
    expect(
      openLastingDocuments({ ...server, AWS_REGION: "us-east-2" }).kind
    ).toBe("blob")
  })

  it("is the bucket when there is one, with or without the token", () => {
    expect(openLastingDocuments(BUCKET).kind).toBe("s3")
    expect(openLastingDocuments({ ...BUCKET, ...BLOB }).kind).toBe("s3")
  })

  it("is never memory", () => {
    const open = (): unknown => openLastingDocuments({ NODE_ENV: "production" })
    expect(open).toThrow(ConfigError)
    expect(open).toThrow(/BLOB_READ_WRITE_TOKEN.*DOCUMENTS_BUCKET/)
  })

  it("is not the Blob store when the bucket is set without its region", () => {
    const open = (): unknown =>
      openLastingDocuments({ ...BLOB, DOCUMENTS_BUCKET: "my-bucket" })
    expect(open).toThrow(ConfigError)
    expect(open).toThrow("AWS_REGION is not")
  })
})
