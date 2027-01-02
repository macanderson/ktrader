import type { Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { SESSION_COOKIE } from "../lib/owner/session"
import { MADE_UP_JOB_SECRET, MADE_UP_KEY } from "../lib/owner/testing"

import { isObject, MOST_BYTES, openRoute, route } from "./http"
import type { AskedBy, RouteHandler } from "./http"
import { memoryLimiter } from "./limits"
import { loggedLines } from "./testing"

const { getViewer, cookies, headers } = vi.hoisted(() => ({
  headers: vi.fn<() => Promise<Headers>>(),
  getViewer: vi.fn<typeof Db.getViewer>(),
  cookies:
    vi.fn<
      () => Promise<{ get(name: string): { value: string } | undefined }>
    >(),
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/headers", () => ({
  cookies,
  headers,
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getViewer,
}))

const SITE = "https://ktrader.test"
const owner: Viewer = { userId: "owner", role: "owner" }
const member: Viewer = {
  userId: "someone",
  role: "member",
  accountId: "someones",
}

const post = (body: BodyInit, headers: Record<string, string> = {}): Request =>
  new Request(`${SITE}/api/thing?run=7`, {
    method: "POST",
    headers: { "sec-fetch-site": "same-origin", ...headers },
    body,
  })

const done = vi.fn<(asked: AskedBy<unknown>) => { ok: true; value: string }>()

const change: RouteHandler = route(
  { feature: "practice_bot", changes: true, body: isObject },
  done
)

async function expectRefused(
  answer: Response,
  status: number,
  reason: string
): Promise<void> {
  expect(answer.status).toBe(status)
  expect(answer.headers.get("cache-control")).toBe("no-store")
  const said = (await answer.json()) as { reason: string; error: string }
  expect(said.reason).toBe(reason)
  expect(said.error).toMatch(/^[A-Z].*\.$/)
}

it("lets nobody keep an answer that a handler made itself, unless it says so", async () => {
  getViewer.mockResolvedValue(owner)
  const cacheOf = async (answer: Response): Promise<string | null> =>
    (
      await route(
        { feature: "signed_in" },
        () => answer
      )(new Request(`${SITE}/api/thing`))
    ).headers.get("cache-control")
  expect(await cacheOf(new Response(null, { status: 204 }))).toBe("no-store")
  const kept = { "Cache-Control": "private, max-age=60" }
  expect(await cacheOf(new Response("x", { headers: kept }))).toBe(
    "private, max-age=60"
  )
})

beforeEach(() => {
  vi.stubEnv("OWNER_ACCESS_KEY", "")
  getViewer.mockReset().mockResolvedValue(owner)
  cookies.mockReset().mockResolvedValue({ get: () => undefined })
  headers.mockReset().mockResolvedValue(new Headers())
  done.mockReset().mockReturnValue({ ok: true, value: "done" })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("route", () => {
  it("hands over who asks, what they sent and where, and sends the answer", async () => {
    const answer = await change(post('{"kind":"stop"}'), {
      params: Promise.resolve({ run: "run-1" }),
    })
    expect(answer.status).toBe(200)
    expect(answer.headers.get("cache-control")).toBe("no-store")
    expect(await answer.json()).toBe("done")
    const asked = done.mock.calls[0]?.[0]
    expect(asked?.viewer).toEqual(owner)
    expect(asked?.body).toEqual({ kind: "stop" })
    expect(asked?.query.get("run")).toBe("7")
    expect(asked?.params).toEqual({ run: "run-1" })
  })

  it("turns a stranger away before anything else is looked at", async () => {
    vi.stubEnv("OWNER_ACCESS_KEY", MADE_UP_KEY)
    cookies.mockResolvedValue({
      get: (name) =>
        name === SESSION_COOKIE ? { value: "v1.1.forged" } : undefined,
    })
    const request = post("{}", { "sec-fetch-site": "cross-site" })
    await expectRefused(await change(request), 401, "signed_out")
    expect(getViewer).not.toHaveBeenCalled()
    expect(request.bodyUsed).toBe(false)
  })

  it("takes the jobs' secret for a session only where a monitor may read", async () => {
    vi.stubEnv("OWNER_ACCESS_KEY", MADE_UP_KEY)
    vi.stubEnv("CRON_SECRET", MADE_UP_JOB_SECRET)
    headers.mockResolvedValue(
      new Headers({ authorization: `Bearer ${MADE_UP_JOB_SECRET}` })
    )
    const monitors = true
    const read = route({ feature: "signed_in", monitors }, done)
    expect((await read()).status).toBe(200)
    await expectRefused(
      await route({ feature: "signed_in" }, done)(),
      401,
      "signed_out"
    )
    const write = route({ feature: "signed_in", changes: true, monitors }, done)
    await expectRefused(await write(post("{}")), 401, "signed_out")
    expect(done).toHaveBeenCalledTimes(1)
    headers.mockResolvedValue(new Headers({ authorization: "Bearer wrong" }))
    await expectRefused(await read(), 401, "signed_out")
  })

  it("refuses a change from another site, and lets it read", async () => {
    const elsewhere = { "sec-fetch-site": "cross-site" }
    await expectRefused(await change(post("{}", elsewhere)), 403, "other_site")
    expect(done).not.toHaveBeenCalled()
    const read = route({ feature: "live" }, done)
    expect((await read(new Request(SITE, { headers: elsewhere }))).status).toBe(
      200
    )
  })

  it("asks for the feature, unless being signed in is enough", async () => {
    getViewer.mockResolvedValue(member)
    await expectRefused(await change(post("{}")), 403, "not_allowed")
    await expectRefused(
      await route({ feature: "journal" }, done)(),
      403,
      "not_allowed"
    )
    expect(done).not.toHaveBeenCalled()
    expect((await route({ feature: "signed_in" }, done)()).status).toBe(200)
  })

  it("leaves a line in the log when an account may not make a change", async () => {
    const warned = vi.spyOn(console, "warn").mockReturnValue()
    getViewer.mockResolvedValue(member)
    await change(post('{"kind":"stop"}'))
    await route({ feature: "journal" }, done)()
    expect(warned.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual(
      [
        {
          event: "request_refused",
          route: "/api/thing",
          method: "POST",
          requestId: null,
          reason: "not_allowed",
          account: "someones",
        },
      ]
    )
  })

  it("refuses what is too large before it is parsed", async () => {
    const parse = vi.spyOn(JSON, "parse")
    const large = JSON.stringify({ text: "x".repeat(MOST_BYTES) })
    await expectRefused(await change(post(large)), 413, "too_large")
    // The sender claims less than it sends, or claims nothing.
    await expectRefused(
      await change(post(large, { "content-length": "2" })),
      413,
      "too_large"
    )
    // It says itself that it is too large, and nothing of it is read.
    const honest = post("{}", { "content-length": String(MOST_BYTES + 1) })
    await expectRefused(await change(honest), 413, "too_large")
    expect(honest.bodyUsed).toBe(false)
    const sent = parse.mock.calls.map(([text]) => text)
    expect(sent).not.toContain(large)
    expect(sent).not.toContain("{}")
    expect(done).not.toHaveBeenCalled()
  })

  it("takes a body of exactly the most", async () => {
    const frame = JSON.stringify({ text: "" }).length
    const body = JSON.stringify({ text: "x".repeat(MOST_BYTES - frame) })
    expect(body).toHaveLength(MOST_BYTES)
    expect((await change(post(body))).status).toBe(200)
  })

  it.each(["", "{", "null", "[]", '"stop"', "7"])(
    "refuses the body %j, which is no object",
    async (body) => {
      await expectRefused(await change(post(body)), 400, "bad_request")
      expect(done).not.toHaveBeenCalled()
    }
  )

  it("holds up whoever asks too often, except for what is spared", async () => {
    const limited = route(
      {
        feature: "practice_bot",
        changes: true,
        body: isObject,
        limit: {
          by: memoryLimiter({ most: 2, withinMs: 60_000, now: () => 1 }),
          spares: ({ kind }) => kind === "stop",
        },
      },
      done
    )
    const arm = '{"kind":"arm"}'
    expect((await limited(post(arm))).status).toBe(200)
    expect((await limited(post(arm))).status).toBe(200)
    const third = await limited(post(arm))
    expect(third.headers.get("retry-after")).toBe("60")
    await expectRefused(third, 429, "too_many")
    expect((await limited(post('{"kind":"stop"}'))).status).toBe(200)
  })

  it("passes a refusal on, and says why a store broke only in the log", async () => {
    // Made up for this test. It opens nothing.
    vi.stubEnv("DATABASE_URL", "secret://database")
    const lines = loggedLines()
    const no = route({ feature: "live" }, () => ({
      ok: false,
      status: 409,
      refusal: { reason: "taken", error: "Somebody was first." },
    }))
    await expectRefused(await no(), 409, "taken")
    expect(lines()).toEqual([])
    const broken = route({ feature: "live" }, () =>
      Promise.reject(new Error("secret://database is down"))
    )
    const answer = await broken(
      new Request(`${SITE}/api/thing?run=7`, {
        headers: { "x-vercel-id": "cle1::made-up" },
      })
    )
    expect(answer.status).toBe(503)
    expect(await answer.json()).toEqual({
      reason: "unreachable",
      error: "The storage did not answer. Try again in a moment.",
    })
    expect(lines()).toEqual([
      {
        event: "request_error",
        route: "/api/thing",
        method: "GET",
        requestId: "cle1::made-up",
        doing: "answering",
        causes: [{ name: "Error", message: "[hidden] is down" }],
      },
    ])
  })
})

describe("openRoute", () => {
  const open = openRoute(({ body }) => ({ ok: true, value: { got: body } }))

  it("asks nobody who they are", async () => {
    vi.stubEnv("OWNER_ACCESS_KEY", MADE_UP_KEY)
    const answer = await open(post('{"key":"x"}'))
    expect(answer.status).toBe(200)
    expect(await answer.json()).toEqual({ got: { key: "x" } })
    expect(getViewer).not.toHaveBeenCalled()
  })

  it("still refuses another site and a large body", async () => {
    await expectRefused(
      await open(post("{}", { "sec-fetch-site": "same-site" })),
      403,
      "other_site"
    )
    await expectRefused(
      await open(post("x".repeat(MOST_BYTES + 1))),
      413,
      "too_large"
    )
  })
})
