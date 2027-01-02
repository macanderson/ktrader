import { expect, it } from "vitest"

import { shepherdSwitch } from "./settings"

const switchOf = (written: string | undefined) =>
  shepherdSwitch({ SHEPHERD_WAKE_LIMIT_USD: written })

it("is off until somebody says what a wake may cost", () => {
  for (const written of [undefined, "", "  "])
    expect(switchOf(written)).toMatchObject({ isOn: false, isMistake: false })
  expect(switchOf(" 2.50 ")).toEqual({
    isOn: true,
    limitUsd: 2.5,
    researchEveryHours: null,
  })
})

it("stays off and says so when the limit is no number of dollars", () => {
  for (const written of ["two", "0", "-1", "Infinity", "NaN", "2 dollars"])
    expect(switchOf(written)).toMatchObject({
      isOn: false,
      isMistake: true,
      why: expect.stringContaining("SHEPHERD_WAKE_LIMIT_USD") as string,
    })
})

it("does research only as often as somebody says, and says so when that cannot be read", () => {
  const every = (hours: string) =>
    shepherdSwitch({
      SHEPHERD_WAKE_LIMIT_USD: "2",
      SHEPHERD_RESEARCH_HOURS: hours,
    })
  expect(every(" 4 ")).toMatchObject({ isOn: true, researchEveryHours: 4 })
  expect(every(" ")).toMatchObject({ isOn: true, researchEveryHours: null })
  // Turns of 5 hours would begin at another time every day.
  for (const wrong of ["5", "0", "-4", "0.5", "24", "often"])
    expect(every(wrong)).toMatchObject({
      isOn: false,
      isMistake: true,
      why: expect.stringContaining("SHEPHERD_RESEARCH_HOURS") as string,
    })
})

it("works for the factory only when somebody says so, and says when that cannot be read", () => {
  const takes = (written: string) =>
    shepherdSwitch({
      SHEPHERD_WAKE_LIMIT_USD: "2",
      SHEPHERD_TAKES_TICKETS: written,
    })
  expect(takes(" yes ")).toMatchObject({ isOn: true, takesTickets: true })
  expect(takes(" ")).not.toHaveProperty("takesTickets")
  expect(takes("true")).toMatchObject({
    isOn: false,
    isMistake: true,
    why: expect.stringContaining("SHEPHERD_TAKES_TICKETS") as string,
  })
})
