/** `GET /api/bots/run` reads the choice of contracts out of its address. */
import { planFor } from "@ktrader/core"
import { newRunId } from "@ktrader/core/bots/run-id"
import { findVersion } from "@ktrader/core/strategy/catalog"
import type * as Db from "@ktrader/db"
import { memoryStore, saveBotHistory } from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { fill, order, run } from "@ktrader/db/testing/samples"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { NOW, OWNER } from "../../../server/testing/tools"
import type { Refusal } from "../../bot/api"
import type { RunLedger } from "../../bots/api"
import { GET } from "./run/route"

const { getViewer, getDocuments, getDb } = vi.hoisted(() => ({
  getViewer: vi.fn<typeof Db.getViewer>(),
  getDocuments: vi.fn<typeof Db.getDocuments>(),
  getDb: vi.fn<typeof Db.getDb>(),
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/headers", () => ({
  cookies: () => Promise.reject(new Error("No test reads a cookie.")),
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getViewer,
  getDocuments,
  getDb,
}))

const TICKER = "KXBTC15M-26DEC281300-00"
const ID = newRunId(false, NOW - 3_600_000)

const PAPER = { ...OWNER, side: "paper" } as const

let database: TestDatabase

beforeAll(async () => {
  database = await openTestDatabase()
  await ensureSchema(database.db)
  const version = findVersion("above-98@1")
  if (!version) throw new Error("The catalog has no above-98@1.")
  const one = { clientId: `${ID}-1`, ticker: TICKER }
  await saveBotHistory(database.db, PAPER, {
    run: run({
      ...{ id: ID, mode: "paper", plan: planFor(version.rule) },
      startedTs: NOW - 3_600_000,
    }),
    orders: [order(one)],
    fills: [fill({ ...one, id: "1", ts: NOW - 1_800_000 })],
  })
  const store = { ...memoryStore(), kind: "blob" as const }
  getViewer.mockResolvedValue(OWNER)
  getDocuments.mockImplementation(() => store)
  getDb.mockResolvedValue(database.db)
})
afterAll(() => database.close())

const ask = (query: string): Promise<Response> =>
  GET(new Request(`https://ktrader.test/api/bots/run?bot=paper${query}`))
const tickersOf = async (query: string): Promise<string[]> => {
  const { run } = (await (await ask(query)).json()) as RunLedger
  if (!run) throw new Error("The bot has a run.")
  return run.trades.map(({ ticker }) => ticker)
}

describe("GET /api/bots/run", () => {
  it.each(["class", "asset", "kind"])(
    "narrows the run by %s, and refuses an id that nothing has",
    async (facet) => {
      const chosen = { class: "currencies", asset: "EURUSD", kind: "above-60" }
      const own = { class: "crypto", asset: "BTC", kind: "updown-15" }
      const key = facet as keyof typeof chosen
      expect(await tickersOf("")).toEqual([TICKER])
      expect(await tickersOf(`&${facet}=${own[key]}`)).toEqual([TICKER])
      expect(await tickersOf(`&${facet}=${chosen[key]}`)).toEqual([])
      const refused = await ask(`&${facet}=nothing`)
      expect(refused.status).toBe(400)
      expect(((await refused.json()) as Refusal).error).toContain(`no ${facet}`)
    }
  )
})
