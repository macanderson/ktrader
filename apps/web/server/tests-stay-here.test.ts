import { expect, it } from "vitest"

// scripts/tests-stay-here.mjs, which the config of these tests loads.
it("runs without a live key and lets no request leave this machine", async () => {
  expect(process.env.BLOB_READ_WRITE_TOKEN).toBeUndefined()
  expect(process.env.DATABASE_URL).toBeUndefined()
  expect(process.env.OWNER_ACCESS_KEY).toBeUndefined()
  await expect(fetch("https://ktrader.invalid/")).rejects.toThrow(
    "Give it a stand-in"
  )
})
