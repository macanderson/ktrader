/** Arming the bot for real money asks for a permission of its own. */
import { type BotStatus, DEFAULT_LIMITS } from "@ktrader/core"
import type { DocumentStore, Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import {
  memoryStore,
  NO_SIGNALS,
  readBotControl,
  writeBotStatus,
} from "@ktrader/db"
import { beforeEach, expect, it, vi } from "vitest"

import type { BotSide } from "../../bot/side"
import { sendCommand } from "./service"

const { can } = vi.hoisted(() => ({ can: vi.fn<typeof Db.can>() }))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  can,
}))

const NOW = Date.UTC(2026, 11, 28, 19)
const HOUR = 3_600_000
const viewer: Viewer = { userId: "owner", role: "owner" }

/** The bot with real money, which waits for its start. */
const WAITING: BotStatus = {
  runId: null,
  heartbeatTs: NOW,
  revision: 0,
  mode: "live",
  state: "off",
  stopReason: null,
  note: "The bot is switched off.",
  limits: DEFAULT_LIMITS,
  cash: 0,
  atRisk: 0,
  pnlToday: 0,
  pnlTotal: 0,
  feesTotal: 0,
  drawdown: 0,
  openOrders: [],
  positions: [],
  armedUntil: 0,
  rule: null,
  shift: { holder: "a", startedTs: NOW, endsTs: null, leaseUntil: NOW + HOUR },
  signals: NO_SIGNALS,
  problem: null,
}

let store: DocumentStore

const send = (side: BotSide, body: unknown) =>
  sendCommand(
    {
      sample: null,
      viewer: { ...viewer, side },
      caller: "person",
      store,
      openDb: () => Promise.resolve(null),
      commit: null,
      now: () => NOW,
      newId: () => "command-1",
    },
    body
  )

const arm = { kind: "arm", forMs: HOUR }

beforeEach(async () => {
  store = { ...memoryStore(), kind: "blob" }
  await writeBotStatus(store, { ...viewer, side: "real" }, WAITING)
  can.mockReset().mockImplementation((_, feature) => feature !== "real_money")
})

it("refuses an account that may only practise", async () => {
  expect(await send("real", arm)).toMatchObject({
    ok: false,
    status: 403,
    refusal: { reason: "not_allowed" },
  })
  expect(can).toHaveBeenCalledWith(
    expect.objectContaining(viewer),
    "real_money"
  )
  const { control } = await readBotControl(store, { ...viewer, side: "real" })
  expect(control).toMatchObject({ enabled: false, armedUntil: 0 })
})

it("still lets that account stop the bot", async () => {
  expect(await send("real", { kind: "stop" })).toMatchObject({ ok: true })
})

it("arms real money for an account that has the permission", async () => {
  can.mockReturnValue(true)
  expect(await send("real", arm)).toMatchObject({
    ok: true,
    value: { reading: { control: { enabled: true, mode: "live" } } },
  })
})

it("does not ask for it on paper", async () => {
  expect(await send("paper", arm)).toMatchObject({ ok: true })
  expect(can).not.toHaveBeenCalledWith(expect.anything(), "real_money")
})
