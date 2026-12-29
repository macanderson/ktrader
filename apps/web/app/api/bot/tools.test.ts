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

  it.each([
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
