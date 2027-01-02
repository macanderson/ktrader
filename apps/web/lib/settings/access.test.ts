import type { Viewer } from "@ktrader/db"
import { expect, it } from "vitest"

import { lockedFields, lockedSettings, mayUse } from "./access"
import { fieldsOf, SETTINGS_PAGES } from "./registry"
import { DEFAULT_SETTINGS } from "./values"

const owner: Viewer = { userId: "owner", role: "owner" }
const member: Viewer = {
  userId: "member",
  role: "member",
  accountId: "someones",
}
const all = SETTINGS_PAGES.flatMap(fieldsOf)

it("locks nothing for the owner", () => {
  expect(lockedSettings(owner)).toEqual([])
  expect(lockedFields(owner, all)).toEqual([])
})

it("locks what the plan leaves out, and never what needs nothing", () => {
  expect(lockedSettings(member).sort()).toEqual(
    Object.keys(DEFAULT_SETTINGS).sort()
  )
  const locked = lockedFields(member, all)
  expect(locked).toContain("watchFalseAlarms")
  for (const open of ["avatar", "name", "theme"])
    expect(locked).not.toContain(open)
  expect(mayUse(member, { needs: null })).toBe(true)
})
