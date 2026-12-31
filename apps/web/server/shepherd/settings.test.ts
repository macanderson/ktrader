import { expect, it } from "vitest"

import { shepherdSwitch } from "./settings"

const switchOf = (written: string | undefined) =>
  shepherdSwitch({ SHEPHERD_WAKE_LIMIT_USD: written })

it("is off until somebody says what a wake may cost", () => {
  for (const written of [undefined, "", "  "])
    expect(switchOf(written)).toMatchObject({ isOn: false, isMistake: false })
  expect(switchOf(" 2.50 ")).toEqual({ isOn: true, limitUsd: 2.5 })
})

it("stays off and says so when the limit is no number of dollars", () => {
  for (const written of ["two", "0", "-1", "Infinity", "NaN", "2 dollars"])
    expect(switchOf(written)).toMatchObject({
      isOn: false,
      isMistake: true,
      why: expect.stringContaining("SHEPHERD_WAKE_LIMIT_USD") as string,
    })
})
