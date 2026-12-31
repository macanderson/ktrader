import { describe, expect, it } from "vitest"

import { deployedCommit } from "./tools"

const COMMIT = "0123456789abcdef0123456789abcdef01234567"

describe("the commit that the bot's server is asked to run", () => {
  it("is the one that production serves", () => {
    expect(
      deployedCommit({
        VERCEL_ENV: "production",
        VERCEL_GIT_COMMIT_SHA: COMMIT,
      })
    ).toBe(COMMIT)
  })

  it("is the one that the image of our own server was built from", () => {
    expect(deployedCommit({ KTRADER_COMMIT: COMMIT })).toBe(COMMIT)
  })

  it.each([
    ["an image without a commit", { KTRADER_COMMIT: "" }],
    ["an image with a short hash", { KTRADER_COMMIT: "0123456" }],
    [
      "a preview that names one",
      { VERCEL_ENV: "preview", KTRADER_COMMIT: COMMIT },
    ],
    [
      "a deployment on Vercel that names no environment",
      { VERCEL: "1", KTRADER_COMMIT: COMMIT, VERCEL_GIT_COMMIT_SHA: COMMIT },
    ],
    ["a preview", { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_SHA: COMMIT }],
    ["an app outside Vercel", {}],
    ["a deployment without a commit", { VERCEL_ENV: "production" }],
    [
      "a short hash",
      { VERCEL_ENV: "production", VERCEL_GIT_COMMIT_SHA: "0123456" },
    ],
  ])("is not known for %s", (_, env) => {
    expect(deployedCommit(env)).toBeNull()
  })
})
