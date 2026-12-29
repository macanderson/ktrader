/** Arming the bot for real money asks for a permission of its own. */
import { defaultPlan, ruleChecksum } from "@ktrader/core"
import type { DocumentStore, Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import { memoryStore, readBotControl, setBotPlan } from "@ktrader/db"
import { beforeEach, expect, it, vi } from "vitest"

import { sendCommand } from "./service"

const { can } = vi.hoisted(() => ({ can: vi.fn<typeof Db.can>() }))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  can,
}))

const NOW = Date.UTC(2026, 11, 28, 19)
const HOUR = 3_600_000
const viewer: Viewer = { userId: "owner", role: "owner" }

let store: DocumentStore

const arm = () =>
  sendCommand(
    {
      sample: null,
      viewer,
      store,
      openDb: () => Promise.resolve(null),
      commit: null,
      now: () => NOW,
      newId: () => "command-1",
    },
    { kind: "arm", forMs: HOUR }
  )

const plan = (mode: "live" | "paper") =>
  setBotPlan(store, viewer, NOW - HOUR, {
    mode,
    plan: {
      ...defaultPlan(),
      counted: true,
      checksum: ruleChecksum(defaultPlan().rule),
    },
    flattenOnStop: false,
  })

beforeEach(() => {
  store = { ...memoryStore(), kind: "blob" }
  can.mockReset().mockImplementation((_, feature) => feature !== "real_money")
})

it("refuses an account that may only practise", async () => {
  await plan("live")
  expect(await arm()).toMatchObject({
    ok: false,
    status: 403,
    refusal: { reason: "not_allowed" },
  })
  expect(can).toHaveBeenCalledWith(viewer, "real_money")
  const { control } = await readBotControl(store, viewer)
  expect(control).toMatchObject({ enabled: false, armedUntil: 0 })
})

it("does not open real money to an account that has the permission", async () => {
  can.mockReturnValue(true)
  await plan("live")
  expect(await arm()).toMatchObject({
    ok: false,
    status: 409,
    refusal: { reason: "real_money_off" },
  })
})

it("does not ask for it on paper", async () => {
  await plan("paper")
  expect(await arm()).toMatchObject({ ok: true })
  expect(can).not.toHaveBeenCalledWith(viewer, "real_money")
})
