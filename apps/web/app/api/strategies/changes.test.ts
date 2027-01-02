/** The two routes that take strategies out of the list and put them back. */
import type { DocumentStore, Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import { beforeEach, expect, it, vi } from "vitest"

import { readDeletedStrategies } from "../../strategies/deleted"
import { POST as deleteThem } from "./delete/route"
import { POST as putBack } from "./restore/route"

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
const ONE = "version:learned-odds@2"
let store: DocumentStore

beforeEach(() => {
  vi.stubEnv("OWNER_LOCK", "off")
  store = { ...memoryStore(), kind: "blob" }
  getViewer.mockResolvedValue(owner)
  getDocuments.mockReturnValue(store)
  getDb.mockResolvedValue(null)
})

const send = (
  to: typeof deleteThem,
  body: unknown,
  from = "same-origin"
): Promise<Response> =>
  to(
    new Request("https://ktrader.test/api/strategies/delete", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": from },
      body: JSON.stringify(body),
    })
  )
const deleted = async () =>
  (await readDeletedStrategies(store, owner)).map(({ name }) => name)

it("deletes a strategy and puts it back", async () => {
  const response = await send(deleteThem, { strategies: [ONE] })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ deleted: await deleted() })
  expect(await deleted()).toHaveLength(1)
  expect((await send(putBack, { strategies: [ONE] })).status).toBe(200)
  expect(await deleted()).toEqual([])
})

it("changes nothing for a strategy that nobody knows, or another page's request", async () => {
  const unknown = await send(deleteThem, {
    strategies: [ONE, "version:gone@1"],
  })
  expect(unknown.status).toBe(404)
  expect(
    (await send(deleteThem, { strategies: [ONE] }, "cross-site")).status
  ).toBe(403)
  for (const body of [{}, { strategies: [] }, { strategies: [ONE, 3] }])
    expect((await send(deleteThem, body)).status).toBe(400)
  expect(await deleted()).toEqual([])
})

it("refuses an account without this part", async () => {
  getViewer.mockResolvedValue({
    userId: "someone",
    role: "member",
    accountId: "someones",
  })
  for (const to of [deleteThem, putBack])
    expect((await send(to, { strategies: [ONE] })).status).toBe(403)
})
