import { beforeEach, expect, it, vi } from "vitest"

import { SIZES_LEFT_OUT, sizesNote } from "./left-out-sizes"

const seal = vi.hoisted(() => ({ result: null as string | null }))
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))
beforeEach(() => void (seal.result = null))

it("a sum of money says that the sizes of order books are left out where the seal keeps them out", () => {
  expect(sizesNote("btc-15m")).toBe(SIZES_LEFT_OUT)
  for (const dataset of ["eth-15m", "btc-hourly", "unknown"])
    expect(sizesNote(dataset)).toBeNull()
})

it("says nothing once the seal is lifted", () => {
  seal.result = "made up"
  expect(sizesNote("btc-15m")).toBeNull()
})
