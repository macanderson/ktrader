import { DOLLAR } from "@ktrader/core/units"
import { describe, expect, expectTypeOf, it } from "vitest"

import { isValid, moneyText, parseMoney } from "./fields"
import {
  fieldsOf,
  findPage,
  FIRST_PAGE,
  SETTING_FIELDS,
  SETTINGS_DOMAINS,
  SETTINGS_PAGES,
} from "./registry"
import {
  ACCOUNT_KEYS,
  DEFAULT_SETTINGS,
  findSetting,
  validSettings,
} from "./values"
import type { Settings } from "./values"

const twice = (names: readonly string[]) =>
  names.filter((name, i) => names.indexOf(name) !== i)

describe("the registry", () => {
  it("gives everything a name of its own", () => {
    expect(twice(SETTINGS_DOMAINS.map(({ id }) => id))).toEqual([])
    expect(twice(SETTINGS_PAGES.map(({ slug }) => slug))).toEqual([])
    expect(
      twice(SETTINGS_PAGES.flatMap(fieldsOf).map(({ key }) => key))
    ).toEqual([])
  })

  it("has addresses that need no escaping, and no empty page or group", () => {
    for (const { slug } of SETTINGS_PAGES)
      expect(slug).toMatch(/^[a-z]+(-[a-z]+)*$/)
    for (const { pages } of SETTINGS_DOMAINS) expect(pages).not.toEqual([])
    for (const { sections } of SETTINGS_PAGES) {
      expect(sections).not.toEqual([])
      for (const { fields } of sections) expect(fields).not.toEqual([])
    }
    expect(findPage(FIRST_PAGE)).toBe(SETTINGS_PAGES[0])
    expect(findPage("nothing-here")).toBeUndefined()
  })

  it("starts every setting with a value that it accepts itself", () => {
    for (const field of SETTING_FIELDS)
      expect(isValid(field, field.default), field.key).toBe(true)
  })

  it("keeps the names and defaults that browsers have saved", () => {
    expect(DEFAULT_SETTINGS).toEqual({
      bankroll: 1_000 * DOLLAR,
      risk: "standard",
      sound: false,
      notifications: false,
      backgroundAlerts: false,
      botAlerts: false,
    })
  })

  it("says what the size is worked out from, and argues for no ceiling", () => {
    const size = SETTING_FIELDS.find(({ key }) => key === "risk")
    expect(size?.help).toContain("bankroll")
    expect(size?.help).not.toMatch(/research|no larger|at most/i)
  })

  it("keeps money with the person and alerts with the device", () => {
    expect(ACCOUNT_KEYS).toEqual(["bankroll", "risk"])
  })

  it("gives every setting its own type", () => {
    expectTypeOf<Settings>().toEqualTypeOf<{
      bankroll: number
      risk: "careful" | "standard"
      sound: boolean
      notifications: boolean
      backgroundAlerts: boolean
      botAlerts: boolean
    }>()
  })
})

describe("validSettings", () => {
  it("keeps what is named and valid, and nothing else", () => {
    expect(
      validSettings({
        bankroll: 5 * DOLLAR,
        risk: "bold",
        sound: "yes",
        theme: "dark",
        "most-at-risk": 1,
        toString: true,
      })
    ).toEqual({ bankroll: 5 * DOLLAR })
    for (const nothing of [null, undefined, 7, "x", [1]])
      expect(validSettings(nothing)).toEqual({})
  })
})

describe("money", () => {
  const field = findSetting("bankroll")
  if (field?.type !== "money") throw new Error("the bankroll is money")

  it.each([
    ["1000", 1_000 * DOLLAR],
    [" $1,250.50 ", 1_250.5 * DOLLAR],
    ["25.", 25 * DOLLAR],
    ["1", DOLLAR],
    ["10,000,000", 10_000_000 * DOLLAR],
  ])("reads %s", (typed, value) => {
    expect(parseMoney(field, typed)).toEqual({ value })
  })

  it.each([
    ["", "Enter an amount in dollars."],
    ["abc", "Enter an amount such as 1,000 or 250.50."],
    ["-5", "Enter an amount such as 1,000 or 250.50."],
    ["1e3", "Enter an amount such as 1,000 or 250.50."],
    ["2.505", "Enter at most 2 digits after the point."],
    ["0.99", "Enter at least $1."],
    ["10000000.01", "Enter at most $10,000,000."],
    ["9".repeat(40), "Enter at most $10,000,000."],
  ])("says what is wrong with %j", (typed, problem) => {
    expect(parseMoney(field, typed)).toEqual({ problem })
  })

  it("shows an amount the way it is typed", () => {
    expect(moneyText(1_000 * DOLLAR)).toBe("1,000")
    expect(moneyText(250.5 * DOLLAR)).toBe("250.50")
    expect(moneyText(1.05 * DOLLAR)).toBe("1.05")
  })
})
