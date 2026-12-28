import { memoryStore, type Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { sampleSources } from "../../../e2e/journal-lab-samples"
import type { Sources } from "../../journal/sources"
import type { PlaybookAnswer } from "./playbook"
import { GET as getHourly } from "./hourly/route"
import { readPlaybookAnswer } from "./playbook"
import { GET } from "./route"

const { getViewer, getDocuments } = vi.hoisted(() => ({
  getViewer: vi.fn<typeof Db.getViewer>(),
  getDocuments: vi.fn<typeof Db.getDocuments>(),
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => undefined }),
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getViewer,
  getDocuments,
}))

const MINUTE = 60_000
/** The owner opened the sealed weeks on this day. */
const OPENING = Date.UTC(2026, 11, 28)
/** The clock of the records called `opened`. */
const LATER = Date.UTC(2027, 0, 17)
const owner: Viewer = { userId: "owner", role: "owner" }

/** Made-up records, written by the real writers: in the sealed weeks, and after they were opened. */
let stored: Sources
let opened: Sources
beforeAll(async () => {
  getViewer.mockResolvedValue(owner)
  stored = await sampleSources("sealed")
  opened = await sampleSources("opened")
}, 120_000)

beforeEach(() => {
  getViewer.mockReset().mockResolvedValue(owner)
  getDocuments.mockReset().mockReturnValue(memoryStore())
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe("GET /api/playbook", () => {
  it("answers that there is no record when nothing is stored, and why", async () => {
    const response = await GET()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({
      state: "no_record",
      storage: "memory",
    })
  })

  it("reads the record of the person who asks from this deployment's storage", async () => {
    getDocuments.mockReturnValue(opened.store)
    vi.useFakeTimers({ now: LATER + 7 * MINUTE, toFake: ["Date"] })
    try {
      const mine = (await (await GET()).json()) as PlaybookAnswer
      expect(mine.state).toBe("ready")
      // The record is kept by person. Somebody else has none.
      getViewer.mockResolvedValue({ userId: "someone", role: "owner" })
      expect(await (await GET()).json()).toMatchObject({ state: "no_record" })
    } finally {
      vi.useRealTimers()
    }
  })

  it("answers for the hourly price levels from a record of their own", async () => {
    getDocuments.mockReturnValue(opened.store)
    vi.useFakeTimers({ now: OPENING + 7 * MINUTE, toFake: ["Date"] })
    try {
      expect(await (await GET()).json()).toMatchObject({ state: "ready" })
      // The made-up records hold none for the hours.
      expect(await (await getHourly()).json()).toMatchObject({
        state: "no_record",
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it("is for the owner only", async () => {
    getViewer.mockResolvedValue({ userId: "someone", role: "member" })
    const response = await GET()
    expect(response.status).toBe(403)
    expect(await response.text()).toBe("")
  })

  it("says so when storage does not answer, without the library's words", async () => {
    getDocuments.mockReturnValue((await sampleSources("failed")).store)
    const response = await GET()
    expect(response.status).toBe(503)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const { error } = (await response.json()) as { error: string }
    expect(error).toMatch(/could not be read/)
    expect(error).not.toMatch(/stand-in/)
  })

  it("does not read a stand-in unless the server was started for it", async () => {
    vi.stubEnv("KTRADER_SAMPLE_RECORDS", "1")
    vi.stubEnv("VERCEL", "1")
    expect(await (await GET()).json()).toMatchObject({ state: "no_record" })
  })
})

describe("what the playbook card is told", () => {
  it("names the rule on duty and since when, and holds back the paper results in the sealed weeks", async () => {
    const answer = await readPlaybookAnswer(stored)
    if (answer.state !== "ready") throw new Error(answer.state)
    expect(answer.duty?.calm.ruleId).toBe("learned-odds")
    expect(answer.duty?.wild.ruleId).toBe("learned-odds")
    expect(answer.since).toBeLessThan(stored.now - 24 * 60 * MINUTE)
    expect(answer.rules.map(({ id }) => id)).toContain("learned-odds")
    // How the rules did rests on sealed windows.
    expect(answer.choice).toBeNull()
    expect(answer.held?.until).toBe(OPENING)
    expect(JSON.stringify(answer)).not.toContain("standings")
  })

  it("shows how each rule did on paper once the sealed weeks are open", async () => {
    const answer = await readPlaybookAnswer(opened)
    if (answer.state !== "ready") throw new Error(answer.state)
    expect(answer.held).toBeNull()
    expect(answer.choice?.standings).toHaveLength(answer.rules.length)
    expect(answer.choice?.standings[0]?.ruleId).toBe("learned-odds")
  })

  it("says that nobody may trade while the record is behind", async () => {
    const answer = await readPlaybookAnswer(await sampleSources("behind"))
    if (answer.state !== "behind") throw new Error(answer.state)
    expect(answer.duty).toBeNull()
    expect(answer.since).toBeNull()
    expect(answer.choice).toBeNull()
    expect(answer.through).toBeLessThan(answer.openTs)
  })
})
