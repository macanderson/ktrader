import { DOLLAR, MOST_CASH } from "@ktrader/core/units"
import type { FalseAlarmChoice } from "@ktrader/core/watch/false-alarms"
import { FALSE_ALARM_CHOICES } from "@ktrader/core/watch/false-alarms"
import { describe, expect, expectTypeOf, it } from "vitest"

import { MAX_TRADE_FIELD, SIZING_FIELDS } from "../../app/bot/money"
import { amountText, isValid, parseAmount } from "./fields"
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

  it("ends no amount before the number that can still be counted exactly", () => {
    const ends = SETTING_FIELDS.flatMap((field) =>
      field.type === "money" || field.type === "percent"
        ? [[field.key, field.max]]
        : []
    )
    expect(ends).toEqual([
      ["bankroll", MOST_CASH],
      ["risk", Number.MAX_SAFE_INTEGER],
      ["maxTrade", MOST_CASH],
    ])
    for (const [key, most] of ends)
      expect(Number.isSafeInteger(most), String(key)).toBe(true)
  })

  it("starts with $100, and with the share of the Kelly stake that the bot starts with", () => {
    expect(DEFAULT_SETTINGS).toEqual({
      bankroll: 100 * DOLLAR,
      risk: 5_000,
      maxTrade: 0,
      sound: false,
      notifications: false,
      backgroundAlerts: false,
      botAlerts: false,
      watchFalseAlarms: "yearly",
      watchTellsDoubt: false,
    })
  })

  it("lets any share of the Kelly stake be chosen, and argues for no ceiling", () => {
    const size = SETTING_FIELDS.find(({ key }) => key === "risk")
    if (size?.type !== "percent") throw new Error("the size is a percentage")
    // From a hundredth of a percent up to the largest number that can be kept.
    expect([size.min, size.max]).toEqual([1, Number.MAX_SAFE_INTEGER])
    expect(size.help).not.toMatch(
      /research|no larger|at most|swings|hardest|careful/i
    )
  })

  it("calls the size of a trade what the Bot page calls it", () => {
    const labelOf = (name: string) =>
      SETTING_FIELDS.find(({ key }) => key === name)?.label
    expect(labelOf("risk")).toBe(SIZING_FIELDS.kelly.label)
    expect(labelOf("maxTrade")).toBe(MAX_TRADE_FIELD.label)
  })

  it("keeps money and the watch with the person, and alerts with the device", () => {
    expect(ACCOUNT_KEYS).toEqual([
      "bankroll",
      "risk",
      "maxTrade",
      "watchFalseAlarms",
      "watchTellsDoubt",
    ])
  })

  it("keeps all choices of one group in one place, because the page says of a group where they are", () => {
    for (const { sections } of SETTINGS_PAGES)
      for (const { title, fields } of sections) {
        const scopes = fields.flatMap((field) =>
          "scope" in field ? [field.scope] : []
        )
        expect(new Set(scopes).size, title).toBeLessThanOrEqual(1)
      }
  })

  it("offers every number of false alarms that the watch knows", () => {
    const field = SETTING_FIELDS.find(({ key }) => key === "watchFalseAlarms")
    if (field?.type !== "choice") throw new Error("it is one of a few")
    expect(field.options.map(({ value }) => value)).toEqual(FALSE_ALARM_CHOICES)
  })

  it("calls that number an aim, because the watch can miss it", () => {
    const field = SETTING_FIELDS.find(({ key }) => key === "watchFalseAlarms")
    if (field?.type !== "choice") throw new Error("it is one of a few")
    expect(field.help).toContain("all signs together aim at")
    for (const { detail } of field.options)
      if (/a false alarm every/.test(detail ?? ""))
        expect(detail).toContain("Aims at a false alarm every")
  })

  it("gives every setting its own type", () => {
    expectTypeOf<Settings>().toEqualTypeOf<{
      bankroll: number
      risk: number
      maxTrade: number
      sound: boolean
      notifications: boolean
      backgroundAlerts: boolean
      botAlerts: boolean
      watchFalseAlarms: FalseAlarmChoice
      watchTellsDoubt: boolean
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
    ["10,000,000.01", 10_000_000 * DOLLAR + DOLLAR / 100],
    ["9,007,199,254.74", MOST_CASH],
  ])("reads %s", (typed, value) => {
    expect(parseAmount(field, typed)).toEqual({ value })
  })

  it.each([
    ["", "Enter an amount in dollars."],
    ["abc", "Enter an amount such as 1,000 or 250.50."],
    ["-5", "Enter an amount such as 1,000 or 250.50."],
    ["1e3", "Enter an amount such as 1,000 or 250.50."],
    ["2.505", "Enter at most 2 digits after the point."],
    ["0.99", "Enter at least $1."],
    // Where sums can no longer be counted to the cent.
    ["9007199254.75", "Enter at most $9,007,199,254.74."],
    ["10,000,000,000", "Enter at most $9,007,199,254.74."],
    ["9".repeat(40), "Enter at most $9,007,199,254.74."],
  ])("says what is wrong with %j", (typed, problem) => {
    expect(parseAmount(field, typed)).toEqual({ problem })
  })

  it("shows an amount the way it is typed", () => {
    expect(amountText(field, 1_000 * DOLLAR)).toBe("1,000")
    expect(amountText(field, 250.5 * DOLLAR)).toBe("250.50")
    expect(amountText(field, 1.05 * DOLLAR)).toBe("1.05")
  })
})

describe("money that may be left out", () => {
  const field = findSetting("maxTrade")
  if (field?.type !== "money") throw new Error("the largest trade is money")

  it("is none when the field is empty, and shown that way", () => {
    expect(parseAmount(field, " ")).toEqual({ value: 0 })
    expect(amountText(field, 0)).toBe("")
    expect(parseAmount(field, "0.01")).toEqual({ value: DOLLAR / 100 })
    expect(parseAmount(field, "0")).toEqual({
      problem: "Enter at least $0.01.",
    })
  })

  it("may be as large as sums can be counted, and storage gives it back", () => {
    expect(parseAmount(field, "9,007,199,254.74")).toEqual({ value: MOST_CASH })
    expect(validSettings({ maxTrade: MOST_CASH, bankroll: MOST_CASH })).toEqual(
      { maxTrade: MOST_CASH, bankroll: MOST_CASH }
    )
    const more = MOST_CASH + DOLLAR / 100
    expect(validSettings({ maxTrade: more, bankroll: more })).toEqual({})
  })
})

describe("a percentage", () => {
  const field = findSetting("risk")
  if (field?.type !== "percent") throw new Error("the size is a percentage")

  it.each([
    ["50", 5_000, "50"],
    ["12.5%", 1_250, "12.5"],
    ["0.01", 1, "0.01"],
    ["33.33 %", 3_333, "33.33"],
    ["100", 10_000, "100"],
    // More than the whole Kelly stake is the owner's choice too.
    ["100.01", 10_001, "100.01"],
    ["250", 25_000, "250"],
    ["1,000%", 100_000, "1,000"],
  ])("reads %s and shows it again", (typed, value, shown) => {
    expect(parseAmount(field, typed)).toEqual({ value })
    expect(amountText(field, value)).toBe(shown)
  })

  it.each([
    ["", "Enter a percentage."],
    ["half", "Enter a percentage such as 25 or 12.5."],
    ["0", "Enter at least 0.01%."],
    // Only a number that is too long to keep is refused.
    ["1".padEnd(20, "0"), "Enter at most 90,071,992,547,409.91%."],
    ["1.234", "Enter at most 2 digits after the point."],
  ])("says what is wrong with %j", (typed, problem) => {
    expect(parseAmount(field, typed)).toEqual({ problem })
  })
})
