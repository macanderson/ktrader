import { STRATEGIES } from "@ktrader/core/strategy/catalog"
import type { Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { makeSession, SESSION_COOKIE, SESSION_MS } from "@/lib/owner/session"
import { MADE_UP_KEY } from "@/lib/owner/testing"
import { pack, unpack } from "@/server/pages/plain"
import { READINGS } from "@/server/pages/readings"

import { GET } from "./route"

const { cookies, getViewer } = vi.hoisted(() => ({
  cookies:
    vi.fn<
      () => Promise<{ get(name: string): { value: string } | undefined }>
    >(),
  getViewer: vi.fn<typeof Db.getViewer>(),
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/headers", () => ({
  cookies,
  headers: () => Promise.resolve(new Headers()),
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getViewer,
  getDocuments: () => memoryStore(),
  getDb: () => Promise.resolve(null),
}))

const owner: Viewer = { userId: "owner", role: "owner" }

const ask = (name: string, asked?: string): Promise<Response> =>
  Promise.resolve(
    GET(
      new Request(
        `https://ktrader.test/api/pages/${name}${asked === undefined ? "" : `?asked=${encodeURIComponent(asked)}`}`
      ),
      { params: Promise.resolve({ name }) }
    )
  )

beforeEach(async () => {
  vi.stubEnv("OWNER_ACCESS_KEY", MADE_UP_KEY)
  const session = await makeSession(MADE_UP_KEY, Date.now() + SESSION_MS)
  cookies.mockReset().mockResolvedValue({
    get: (name) => (name === SESSION_COOKIE ? { value: session } : undefined),
  })
  getViewer.mockReset().mockResolvedValue(owner)
})
afterEach(() => {
  vi.unstubAllEnvs()
})

it("answers a reading, and lets nobody keep it", async () => {
  const answer = await ask("account", "null")
  expect(answer.status).toBe(200)
  expect(answer.headers.get("cache-control")).toBe("no-store")
  expect(unpack(await answer.text())).toMatchObject({
    told: { name: expect.any(String) as unknown },
  })
})

it("tells a page of settings that does not exist from a wrong question", async () => {
  const none = await ask("settings", pack("no-such-page"))
  expect(none.status).toBe(200)
  expect(unpack(await none.text())).toEqual({ told: null })
  expect((await ask("settings", pack(7))).status).toBe(400)
})

it("tells a bot that is not on the list from one that is", async () => {
  const told = async (name: string, id: string): Promise<unknown> => {
    const answer = await ask(name, pack(id))
    expect(answer.status, `${name} ${id}`).toBe(200)
    return unpack(await answer.text())
  }
  for (const id of ["", "nobody", "../paper"]) {
    expect(await told("bot", id)).toEqual({ told: "not_on_list" })
    expect(await told("newestRun", id)).toMatchObject({
      told: { ok: false, refusal: { reason: "no_such_bot" } },
    })
    expect(await told("botSwitch", id)).toMatchObject({ told: { name: null } })
  }
  expect(await told("bot", "paper")).toMatchObject({ told: { bot: "paper" } })
  expect(await told("botSwitch", "paper")).toMatchObject({
    told: { name: expect.any(String) as unknown },
  })
})

it("answers the shepherd's page, also for a place in its list that is none", async () => {
  for (const [name, asked] of [
    ["wakes", null],
    ["wakes", "../control"],
    ["candidates", null],
    ["candidates", 1],
  ] as const) {
    const answer = await ask(name, pack(asked))
    expect(answer.status, `${name} ${asked}`).toBe(200)
    expect(unpack(await answer.text())).not.toEqual({ told: null })
  }
})

it("answers the experiments and the changes, also without a database and for a place that is none", async () => {
  const none = {
    ...{ text: null, subject: null, status: null, partOf: null },
    before: "nowhere",
  }
  for (const [name, asked, told] of [
    ["labResults", { isUnusedWhole: false }, { ok: false }],
    ["experiments", none, { ok: false }],
    ["experiment", "sample-exit-65", { ok: false }],
    ["changes", { before: "nowhere" }, { problems: [] }],
  ] as const) {
    const answer = await ask(name, pack(asked))
    expect(answer.status, name).toBe(200)
    expect(unpack(await answer.text())).toMatchObject({ told })
  }
  expect(
    (await ask("experiments", pack({ ...none, status: "finished" }))).status
  ).toBe(400)
})

it("answers the strategies of the Lab, also for one that the catalog does not have", async () => {
  const told = async (name: string, asked: unknown): Promise<unknown> =>
    unpack(await (await ask(name, pack(asked))).text())
  expect(await told("labStrategies", null)).toMatchObject({
    told: {
      strategies: STRATEGIES.map(({ id }) => ({ id })),
      problems: [],
    },
  })
  expect(await told("labStrategy", "learned-odds")).toMatchObject({
    told: { found: { id: "learned-odds" } },
  })
  expect(await told("labStrategy", "nobody")).toMatchObject({
    told: { found: null },
  })
  // An account without bots gets none of it.
  getViewer.mockResolvedValue({
    userId: "someone",
    role: "member",
    accountId: "someones",
  })
  expect(await told("labStrategies", null)).toEqual({ told: null })
  expect(await told("labStrategy", "learned-odds")).toEqual({ told: null })
})

it("refuses a name that is no reading", async () => {
  for (const name of ["nothing", "constructor", "toString", "__proto__"])
    expect((await ask(name, "null")).status, name).toBe(404)
})

it("refuses every reading that is asked with something else", async () => {
  for (const name of Object.keys(READINGS))
    for (const asked of [undefined, "", "{", '{"other":1}', "[1]"]) {
      const answer = await ask(name, asked)
      expect(answer.status, `${name} ${asked}`).toBe(400)
      expect(await answer.json()).toMatchObject({ reason: "bad_request" })
    }
})
