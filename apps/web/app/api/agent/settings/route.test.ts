/** What a change of the agent's keys leaves in the record of the account: where the key goes, and never the key. */
import type * as Db from "@ktrader/db"
import { type DocumentStore, memoryStore, type Viewer } from "@ktrader/db"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import type {
  AgentSettingsAsked,
  AgentSettingsShown,
} from "../../../../lib/agent/provider"
import { accountRecord } from "../../../../server/record/account"
import { newestLines, withOutcomes } from "../../../../server/record/record"

import { POST } from "./route"

const { getViewer, getDocuments } = vi.hoisted(() => ({
  getViewer: vi.fn<typeof Db.getViewer>(),
  getDocuments: vi.fn<typeof Db.getDocuments>(),
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/headers", () => ({
  cookies: () => Promise.reject(new Error("No test reads a cookie.")),
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getViewer,
  getDocuments,
}))

const owner: Viewer = { userId: "owner", role: "owner" }
// Made up for these tests. It opens nothing.
const KEY = "sk-other-made-up-0123456789"

let store: DocumentStore
beforeEach(() => {
  store = { ...memoryStore(), kind: "blob" }
  vi.stubEnv("OWNER_LOCK", "off")
  vi.stubEnv("OWNER_ACCESS_KEY", "")
  vi.stubEnv("STELLA_TOKEN", "a-made-up-secret-that-locks-the-key")
  for (const name of ["ANTHROPIC_API_KEY", "OPENROUTER_API_KEY"])
    vi.stubEnv(name, "")
  vi.stubGlobal("fetch", () => Promise.reject(new Error("No test asks out.")))
  getViewer.mockResolvedValue(owner)
  getDocuments.mockImplementation(() => store)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const post = (body: AgentSettingsAsked): Promise<Response> =>
  Promise.resolve(
    POST(
      new Request("https://ktrader.test/api/agent/settings", {
        method: "POST",
        headers: { "sec-fetch-site": "same-origin" },
        body: JSON.stringify(body),
      })
    )
  )

const save = (
  over: Partial<Extract<AgentSettingsAsked, { kind: "save" }>>
): Promise<Response> =>
  post({
    ...{ kind: "save", id: null, name: "Mine", provider: "other" },
    ...{ api: "openai", endpoint: "https://a.example/v1/", model: "one" },
    ...{ effort: "high", ...over },
  })

/** The changes as the record keeps them, newest first. The key must be in none of its documents. */
async function written(...secrets: string[]) {
  const folder = accountRecord(owner)
  const { documents } = await store.list(folder, null)
  expect(documents.length).toBeGreaterThan(0)
  for (const { name } of documents) {
    const text = new TextDecoder().decode((await store.read(name))?.body)
    for (const secret of [KEY, ...secrets]) expect(text).not.toContain(secret)
  }
  const read = await newestLines(store, folder, () => false)
  if (read.state === "damaged") throw new Error(`${read.name} is damaged.`)
  return withOutcomes(read.lines, "change")
}

it("writes down the address that the key goes to, each time it changes, and never the key", async () => {
  const added = await save({ key: ` ${KEY} ` })
  expect(added.status).toBe(200)
  const shown = (await added.json()) as AgentSettingsShown
  const id = shown.credentials[0]?.id ?? ""
  // Another path on the same server needs no new key, and only the address tells the two apart.
  expect((await save({ id, endpoint: "https://a.example/v2" })).status).toBe(
    200
  )
  const moved = { id, endpoint: "https://b.example/v1", key: KEY }
  expect((await save(moved)).status).toBe(200)

  const same = {
    ...{ kind: "save", name: "Mine", provider: "other", api: "openai" },
    ...{ model: "one", effort: "high" },
  }
  const line = (input: object) => ({
    ...{ capability: "agent_settings_save", input: { ...same, ...input } },
    outcome: { kind: "done" },
  })
  expect(await written()).toMatchObject([
    line({ id, endpoint: "https://b.example/v1", key: "new" }),
    line({ id, endpoint: "https://a.example/v2", key: "kept" }),
    line({
      ...{ id: null, endpoint: "https://a.example/v1", key: "new" },
      place: "last",
    }),
  ])
})

it("writes down the address of a known provider, whatever was sent", async () => {
  await save({ provider: "openrouter", key: KEY })
  expect(await written()).toMatchObject([
    { input: { api: "openai", endpoint: "https://openrouter.ai/api/v1" } },
  ])
})

it("leaves an address out that it refuses, as it can hold a key", async () => {
  const endpoint = "https://a.example/v1?token=made-up-in-the-address"
  expect((await save({ endpoint, key: KEY })).status).toBe(400)
  expect(await written("made-up-in-the-address")).toMatchObject([
    { input: { endpoint: null, key: "new" }, outcome: { kind: "refused" } },
  ])
})

it("names the keys that were put in another order or removed", async () => {
  await save({ name: "First", key: KEY })
  const answer = await save({
    ...{ name: "Second", endpoint: "https://b.example/v1", key: KEY },
  })
  const { credentials } = (await answer.json()) as AgentSettingsShown
  const [first, second] = credentials.map(({ id, name, endpoint }) => ({
    ...{ id, name, endpoint },
  }))
  if (!first || !second) throw new Error("Two keys were saved.")
  await post({ kind: "order", ids: [second.id, first.id] })
  await post({ kind: "remove", id: first.id })
  expect((await written()).slice(0, 2)).toMatchObject([
    { input: { kind: "remove", ...first }, outcome: { kind: "done" } },
    { input: { kind: "order", keys: [second, first] } },
  ])
})
