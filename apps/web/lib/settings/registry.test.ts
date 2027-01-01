import type { FalseAlarmChoice } from "@ktrader/core/watch/false-alarms"
import { FALSE_ALARM_CHOICES } from "@ktrader/core/watch/false-alarms"
import { describe, expect, expectTypeOf, it } from "vitest"

import { isValid } from "./fields"
import {
  fieldsOf,
  findPage,
  FIRST_PAGE,
  SETTING_FIELDS,
  SETTINGS_DOMAINS,
  SETTINGS_PAGES,
} from "./registry"
import { ACCOUNT_KEYS, DEFAULT_SETTINGS, validSettings } from "./values"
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

  it("starts quiet, and with one false alarm a year", () => {
    expect(DEFAULT_SETTINGS).toEqual({
      sound: false,
      notifications: false,
      backgroundAlerts: false,
      botAlerts: false,
      watchFalseAlarms: "yearly",
      watchTellsDoubt: false,
    })
  })

  it("has no size of a trade: that belongs to each bot", () => {
    expect(findPage("position-size")).toBeUndefined()
    expect(validSettings({ bankroll: 5, risk: 500, maxTrade: 0 })).toEqual({})
  })

  it("keeps the watch with the person, and alerts with the device", () => {
    expect(ACCOUNT_KEYS).toEqual(["watchFalseAlarms", "watchTellsDoubt"])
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
        watchTellsDoubt: true,
        watchFalseAlarms: "never",
        sound: "yes",
        theme: "dark",
        "agent-keys": 1,
        toString: true,
      })
    ).toEqual({ watchTellsDoubt: true })
    for (const nothing of [null, undefined, 7, "x", [1]])
      expect(validSettings(nothing)).toEqual({})
  })
})
