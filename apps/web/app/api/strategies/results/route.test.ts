import type { Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import { beforeEach, expect, it, vi } from "vitest"

import { GET } from "./route"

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

const owner: Viewer = { userId: "owner", role: "owner" }

beforeEach(() => {
  vi.stubEnv("OWNER_LOCK", "off")
  getViewer.mockResolvedValue(owner)
  getDocuments.mockReturnValue({ ...memoryStore(), kind: "blob" })
  getDb.mockResolvedValue(null)
})

const ask = (query: string): Promise<Response> =>
  GET(new Request(`https://ktrader.test/api/strategies/results?${query}`))

it("answers with the strategy that a bot trades", async () => {
  const response = await ask("bot=paper")
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    results: [
      {
        title: "Learned odds 5: favorites, pays up to 10¢ more",
        row: { assigned: ["paper", "real"], trading: [] },
      },
    ],
  })
})

it("answers with nothing for a rule that nobody knows", async () => {
  const response = await ask(`hash=${"0".repeat(64)}`)
  expect(await response.json()).toEqual({ results: [null] })
})

it("refuses a request that names neither", async () => {
  for (const query of ["", "bot=other", "hash=short"])
    expect((await ask(query)).status, query).toBe(400)
})

it("refuses an account without this part", async () => {
  getViewer.mockResolvedValue({
    userId: "someone",
    role: "member",
    accountId: "someones",
  })
  expect((await ask("bot=paper")).status).toBe(403)
})
