import { memoryStore, type Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import { expect, it, vi } from "vitest"

import { signalsFor } from "./storage"

vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getDocuments: () => memoryStore(),
  getDb: () => Promise.resolve(null),
}))

const member: Viewer = { userId: "user-1", role: "member", accountId: "one" }

it("opens ktrader's own signals to nobody whose account does not include them", async () => {
  expect(await signalsFor(member)).toBeNull()
})

it("opens them to the owner", async () => {
  const signals = await signalsFor({ userId: "owner", role: "owner" })
  expect(await signals?.store.read("journal/2026-12-28/13-05.json")).toBeNull()
})
