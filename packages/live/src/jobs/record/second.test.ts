import { describe, expect, it } from "vitest"

import { NO_SECOND_COPY, readSecondCopy } from "./second"

const FIRST = "vercel_blob_rw_AbC123_firstsecret"
const SECOND = "vercel_blob_rw_XyZ789_secondsecret"

describe("the second copy", () => {
  it("is the store whose token is set", () => {
    expect(
      readSecondCopy({
        BLOB_READ_WRITE_TOKEN: FIRST,
        RECORDER_SECOND_BLOB_TOKEN: ` ${SECOND} `,
      })
    ).toEqual({ token: SECOND, why: null })
    // On Vercel the first store is often known by its name only.
    expect(
      readSecondCopy({
        BLOB_STORE_ID: "store_AbC123",
        RECORDER_SECOND_BLOB_TOKEN: SECOND,
      })
    ).toEqual({ token: SECOND, why: null })
  })

  it("may be the Blob store of before, once the first copy is in S3", () => {
    expect(
      readSecondCopy({
        DOCUMENTS_BUCKET: "my-bucket",
        BLOB_READ_WRITE_TOKEN: FIRST,
        RECORDER_SECOND_BLOB_TOKEN: FIRST,
      })
    ).toEqual({ token: FIRST, why: null })
    expect(readSecondCopy({ DOCUMENTS_BUCKET: "my-bucket" }).why).toBe(
      NO_SECOND_COPY
    )
  })

  it("is missing when the token is, and the sentence says what to do", () => {
    for (const env of [{}, { RECORDER_SECOND_BLOB_TOKEN: "  " }])
      expect(readSecondCopy(env)).toEqual({ token: null, why: NO_SECOND_COPY })
    expect(NO_SECOND_COPY).toBe(
      "RECORDER_SECOND_BLOB_TOKEN is not set, so the recording is kept in one store only. Create a second private Blob store and set its read-write token to have two copies."
    )
  })

  it.each([
    { BLOB_READ_WRITE_TOKEN: FIRST, RECORDER_SECOND_BLOB_TOKEN: FIRST },
    {
      BLOB_READ_WRITE_TOKEN: FIRST,
      RECORDER_SECOND_BLOB_TOKEN: "vercel_blob_rw_abc123_othersecret",
    },
    {
      BLOB_STORE_ID: "store_abc123",
      RECORDER_SECOND_BLOB_TOKEN: FIRST,
    },
    { BLOB_READ_WRITE_TOKEN: "custom", RECORDER_SECOND_BLOB_TOKEN: "custom" },
  ])("is not a copy when it is the first store again", (env) => {
    const second = readSecondCopy(env)
    expect(second.token).toBeNull()
    expect(second.why).toBe(
      "RECORDER_SECOND_BLOB_TOKEN belongs to the store that holds the first copy. A second copy in the same store protects nothing, so the recording is kept in one store only. Set it to the token of another private Blob store."
    )
    // The sentence never holds a part of a token.
    expect(second.why).not.toMatch(/secret|abc123/i)
  })
})
