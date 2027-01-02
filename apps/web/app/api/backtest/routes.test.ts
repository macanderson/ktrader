import { BOT_REACTION } from "@ktrader/core"
import { summarize } from "@ktrader/core/sim/stats"
import { ruleWith } from "@ktrader/core/sim/testing"
import type { Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type {
  BacktestSetup,
  FinishAnswer,
  Refusal,
  RunTicket,
} from "../../../lib/backtest/api"
import { PATHS } from "../../../lib/backtest/api"
import {
  publishSample,
  SAMPLE_DATASET,
  sampleDays,
  sampleStore,
} from "../../../lib/backtest/testing"
import { loggedLines } from "../../../server/testing"
import { GET } from "./route"
import { POST as postRule } from "./rules/route"
import { POST as postResult } from "./runs/[run]/result/route"
import { POST as postRun } from "./runs/route"
import { GET as getShard } from "./shards/[dataset]/[shard]/route"

const { getViewer, getDocuments, getDb } = vi.hoisted(() => ({
  getViewer: vi.fn<typeof Db.getViewer>(),
  getDocuments: vi.fn<typeof Db.getDocuments>(),
  getDb: vi.fn<typeof Db.getDb>(),
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getViewer,
  getDocuments,
  getDb,
}))

const DAY = 86_400_000
const FIRST_DAY = Date.UTC(2026, 9, 5)
const LOCKED_FROM = FIRST_DAY + 7 * DAY
const ORIGIN = "https://ktrader.test"

const owner: Viewer = { userId: "owner", role: "owner" }
const member: Viewer = {
  userId: "someone",
  role: "member",
  accountId: "someones",
}

beforeEach(async () => {
  const store = sampleStore()
  await publishSample(
    store,
    sampleDays({ firstDay: FIRST_DAY, days: 10, perDay: 4 }),
    LOCKED_FROM
  )
  getViewer.mockReset().mockResolvedValue(owner)
  getDocuments.mockReset().mockReturnValue(store)
  getDb.mockReset().mockResolvedValue(null)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const post = (
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
): Request =>
  new Request(ORIGIN + path, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  })

const getSetup = (): Promise<Response> => GET(new Request(ORIGIN + PATHS.setup))

const start = (): Promise<Response> =>
  postRun(
    post(PATHS.runs, {
      datasetId: SAMPLE_DATASET,
      locked: false,
      rule: ruleWith(),
      reaction: BOT_REACTION,
      from: FIRST_DAY,
      to: FIRST_DAY + 30 * DAY,
    })
  )

const shard = (name: string, runId: string | null = null): Promise<Response> =>
  getShard(new Request(ORIGIN + PATHS.shard(SAMPLE_DATASET, name, runId)), {
    params: Promise.resolve({ dataset: SAMPLE_DATASET, shard: name }),
  })

const finish = (runId: string, body: unknown): Promise<Response> =>
  postResult(post(PATHS.result(runId), body), {
    params: Promise.resolve({ run: runId }),
  })

describe("the routes of the Backtest page", () => {
  it("take a run from the setup to its result", async () => {
    const setup = (await (await getSetup()).json()) as BacktestSetup
    expect(setup.missing).toEqual(["database"])
    expect(setup.datasets[0]?.days).toHaveLength(10)

    const started = await start()
    expect(started.status).toBe(200)
    expect(started.headers.get("cache-control")).toBe("no-store")
    const ticket = (await started.json()) as RunTicket
    expect(ticket.tried).toBe(1)
    expect(ticket.days).toHaveLength(7)

    const [day] = ticket.days
    const loaded = await shard(day?.name ?? "")
    expect(loaded.status).toBe(200)
    expect(loaded.headers.get("content-type")).toBe("application/octet-stream")
    // An open day never changes, and it is the owner's alone.
    expect(loaded.headers.get("cache-control")).toBe(
      "private, max-age=31536000, immutable"
    )
    expect((await loaded.arrayBuffer()).byteLength).toBe(day?.bytes)

    const finished = await finish(ticket.run.id, {
      datasetId: SAMPLE_DATASET,
      end: { kind: "result", stats: summarize([]), verdict: "too_few" },
    })
    expect(finished.status).toBe(200)
    const { dataset } = (await finished.json()) as FinishAnswer
    expect(dataset.tries).toBe(1)
    expect(dataset.runs[0]?.end?.kind).toBe("result")
  })

  it("keep a locked day, and say why in words", async () => {
    const setup = (await (await getSetup()).json()) as BacktestSetup
    const locked = setup.datasets[0]?.days.find((day) => day.locked)
    const ticket = (await (await start()).json()) as RunTicket
    for (const runId of [null, ticket.run.id, "made-up"]) {
      const refused = await shard(locked?.name ?? "", runId)
      expect(refused.status).toBe(403)
      expect(refused.headers.get("cache-control")).toBe("no-store")
      const { reason, error } = (await refused.json()) as Refusal
      expect(reason).toBe("locked")
      expect(error).toMatch(/^This day is locked\./)
    }
  })

  it("stamp a run with the server's time, whatever the request says", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 9, 20, 12) })
    const response = await postRun(
      post(PATHS.runs, {
        datasetId: SAMPLE_DATASET,
        locked: false,
        rule: ruleWith(),
        reaction: BOT_REACTION,
        from: FIRST_DAY,
        to: FIRST_DAY + 30 * DAY,
        ts: 1,
        now: 1,
      })
    )
    const { run } = (await response.json()) as RunTicket
    expect(run.ts).toBe(Date.UTC(2026, 9, 20, 12))
    expect(run.id).toMatch(/^[0-9a-f-]{36}$/)
  })

  it("answer what is not JSON, and what is not a request, with a sentence", async () => {
    for (const body of ["{", "", "null", "[]"]) {
      const response = await postRun(post(PATHS.runs, body))
      expect(response.status).toBe(400)
      expect(((await response.json()) as Refusal).reason).toBe("bad_request")
    }
    expect((await finish("run", "{")).status).toBe(400)
    expect((await postRule(post(PATHS.rules, "{"))).status).toBe(400)
  })

  it("say what is missing instead of failing", async () => {
    getDocuments.mockReturnValue({ ...sampleStore(), kind: "memory" })
    const setup = (await (await getSetup()).json()) as BacktestSetup
    expect(setup).toEqual({
      missing: ["file_storage", "database"],
      problems: [],
      datasets: [],
      rules: [],
      gone: [],
    })
    const run = await start()
    expect(run.status).toBe(503)
    expect(((await run.json()) as Refusal).reason).toBe("no_file_storage")
    const rule = await postRule(
      post(PATHS.rules, { name: "Always yes", rule: ruleWith() })
    )
    expect(rule.status).toBe(503)
    expect(((await rule.json()) as Refusal).reason).toBe("no_database")
  })

  it("answer with a sentence when the storage breaks, and keep its words to themselves", async () => {
    const broken = (): Promise<never> =>
      Promise.reject(new Error("postgres://user:hunter2@db.example/ktrader"))
    getDocuments.mockReturnValue({
      ...sampleStore(),
      read: broken,
      list: broken,
      compareAndSwap: broken,
    })
    getDb.mockImplementation(broken)
    const responses = [
      await getSetup(),
      await start(),
      await shard("any.bin"),
      await finish("run", {
        datasetId: SAMPLE_DATASET,
        end: { kind: "problem", problem: "It broke." },
      }),
      await postRule(post(PATHS.rules, { name: "x", rule: ruleWith() })),
    ]
    for (const response of responses) {
      const text = await response.text()
      expect(text).not.toContain("hunter2")
      expect(response.headers.get("cache-control")).toBe("no-store")
    }
    expect(responses.map(({ status }) => status)).toEqual([
      200, 503, 503, 503, 503,
    ])
  })

  it("take a command from ktrader's own pages and from no other site", async () => {
    const rule = { name: "Always yes", rule: ruleWith() }
    const end = {
      datasetId: SAMPLE_DATASET,
      end: { kind: "problem", problem: "It broke." },
    }
    const run = {
      datasetId: SAMPLE_DATASET,
      locked: false,
      rule: ruleWith(),
      reaction: BOT_REACTION,
      from: FIRST_DAY,
      to: FIRST_DAY + 30 * DAY,
    }
    const commands = (headers: Record<string, string>) => [
      postRule(post(PATHS.rules, rule, headers)),
      postRun(post(PATHS.runs, run, headers)),
      postResult(post(PATHS.result("run"), end, headers), {
        params: Promise.resolve({ run: "run" }),
      }),
    ]
    for (const site of ["cross-site", "same-site"])
      for (const command of commands({ "sec-fetch-site": site })) {
        const response = await command
        expect(response.status).toBe(403)
        expect(response.headers.get("cache-control")).toBe("no-store")
        expect(((await response.json()) as Refusal).reason).toBe("other_site")
      }
    // Nothing was written down.
    const setup = (await (await getSetup()).json()) as BacktestSetup
    expect(setup.datasets[0]?.tries).toBe(0)

    const own = await Promise.all(commands({ "sec-fetch-site": "same-origin" }))
    // No database here, a run that starts, and one that nobody knows.
    expect(own.map(({ status }) => status)).toEqual([503, 200, 404])
  })

  it("turn away whoever may not backtest", async () => {
    getViewer.mockResolvedValue(member)
    const responses = [
      await getSetup(),
      await start(),
      await shard("any.bin"),
      await finish("run", { datasetId: SAMPLE_DATASET, end: null }),
      await postRule(post(PATHS.rules, { name: "x", rule: ruleWith() })),
    ]
    expect(responses.map(({ status }) => status)).toEqual([
      403, 403, 403, 403, 403,
    ])
    for (const response of responses)
      expect(((await response.json()) as Refusal).reason).toBe("not_allowed")
  })

  it("leave a line in the log when storage breaks, and answer as before", async () => {
    const lines = loggedLines()
    getDb.mockRejectedValue(
      Object.assign(new Error("password authentication failed"), {
        code: "28P01",
      })
    )
    const setup = (await (await getSetup()).json()) as BacktestSetup
    expect(setup.problems).toHaveLength(1)
    getDocuments.mockImplementation(() => {
      throw new Error("no store")
    })
    const broken = await start()
    expect(broken.status).toBe(503)
    expect(await broken.json()).toEqual({
      reason: "unreachable",
      error: "The storage did not answer. Try again in a moment.",
    })
    expect(lines()).toMatchObject([
      {
        route: PATHS.setup,
        method: "GET",
        doing: "reading the saved rules",
        causes: [{ code: "28P01" }],
      },
      {
        route: PATHS.runs,
        method: "POST",
        doing: "answering",
        causes: [{ message: "no store" }],
      },
    ])
  })
})
