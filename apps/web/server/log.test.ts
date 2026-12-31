import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { onRequestError } from "../instrumentation"
import { inRequest, logError, requestIdOf, whereOf } from "./log"
import { loggedLines } from "./testing"

// Made up for these tests. They open nothing.
const PASSWORD = "made-up p@ssword"
const DATABASE_URL = `postgres://web:${encodeURIComponent(PASSWORD)}@db.test/ktrader`

const request = new Request("https://ktrader.test/api/thing?before=private", {
  method: "POST",
  headers: { "x-vercel-id": "cle1::made-up-1" },
})

const coded = (message: string, code: string, cause?: unknown): Error =>
  Object.assign(new Error(message, { cause }), { code })

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", DATABASE_URL)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("logError", () => {
  it("writes one line with the route, the request and every cause", () => {
    const lines = loggedLines()
    const cause = coded("password authentication failed", "28P01")
    inRequest(whereOf(request), () =>
      logError("reading", new Error("The query failed.", { cause }))
    )
    expect(lines()).toEqual([
      {
        event: "request_error",
        route: "/api/thing",
        method: "POST",
        requestId: "cle1::made-up-1",
        doing: "reading",
        causes: [
          { name: "Error", message: "The query failed." },
          {
            name: "Error",
            message: "password authentication failed",
            code: "28P01",
          },
        ],
      },
    ])
  })

  it("hides an address with a password, and the password on its own", () => {
    const lines = loggedLines()
    logError(
      "reading",
      new Error(`No answer from ${DATABASE_URL}`, {
        cause: new Error(
          `Tried ${PASSWORD} and ${encodeURIComponent(PASSWORD)}`
        ),
      })
    )
    expect(lines()).toMatchObject([
      {
        causes: [
          { message: "No answer from [hidden]" },
          { message: "Tried [hidden] and [hidden]" },
        ],
      },
    ])
  })

  it("leaves no part of a secret where a long message is cut", () => {
    const lines = loggedLines()
    logError("reading", new Error("x".repeat(990) + DATABASE_URL))
    expect(JSON.stringify(lines())).not.toContain("postgres")
  })

  it("leaves out the values of a query", () => {
    const lines = loggedLines()
    logError(
      "reading",
      new Error("Failed query: select $1\nparams: somebody@example.test")
    )
    expect(lines()).toMatchObject([
      { causes: [{ message: "Failed query: select $1" }] },
    ])
  })

  it("leaves out a value that Postgres quotes", () => {
    const lines = loggedLines()
    const said = 'invalid input syntax for type bigint: "somebody "x" else"'
    logError("reading", coded(said, "22P02"))
    logError("reading", coded('relation "ktrader.runs" is missing', "42P01"))
    expect(lines()).toMatchObject([
      {
        causes: [
          { message: 'invalid input syntax for type bigint: "[value]"' },
        ],
      },
      { causes: [{ message: 'relation "ktrader.runs" is missing' }] },
    ])
  })

  it("hides the secrets that the platform for customers will bring", () => {
    const lines = loggedLines()
    vi.stubEnv("STRIPE_SECRET_KEY", "made-up-stripe-key")
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", "made-up-aws-key")
    vi.stubEnv("BETTER_AUTH_SECRET", "made-up-auth-secret")
    vi.stubEnv("BETTER_AUTH_URL", "https://ktrader.test")
    logError(
      "paying",
      new Error(
        "made-up-stripe-key made-up-aws-key made-up-auth-secret https://ktrader.test"
      )
    )
    expect(lines()).toMatchObject([
      {
        causes: [
          { message: "[hidden] [hidden] [hidden] https://ktrader.test" },
        ],
      },
    ])
  })

  it("takes whatever is thrown, also outside a request", () => {
    const lines = loggedLines()
    const circle = new Error("round")
    circle.cause = circle
    for (const thrown of ["words", undefined, Object.create(null), circle])
      logError("reading", thrown)
    expect(lines()).toHaveLength(4)
    expect(lines()[0]).toMatchObject({
      route: null,
      requestId: null,
      causes: [{ name: "string", message: "words" }],
    })
  })

  it("keeps requests that run at the same time apart", async () => {
    const lines = loggedLines()
    await Promise.all(
      ["/a", "/b"].map((path) =>
        inRequest(
          whereOf(new Request(`https://ktrader.test${path}`)),
          async () => {
            await Promise.resolve()
            logError(path, new Error("down"))
          }
        )
      )
    )
    for (const line of lines()) expect(line.route).toBe(line.doing)
  })
})

describe("the name of a request", () => {
  const named = (headers: Record<string, string>) =>
    requestIdOf(new Headers(headers))

  it("is Vercel's, or that of AWS's load balancer", () => {
    const balancer = "Root=1-67891233-abcdef012345678912345678"
    expect(named({ "x-amzn-trace-id": balancer })).toBe(balancer)
    expect(
      named({ "x-amzn-trace-id": balancer, "x-vercel-id": "cle1::made-up" })
    ).toBe("cle1::made-up")
    expect(named({})).toBeNull()
  })

  it("is cut when somebody sends a long one", () => {
    expect(named({ "x-amzn-trace-id": "x".repeat(5_000) })).toHaveLength(200)
  })
})

describe("onRequestError", () => {
  it("writes the same kind of line for an error that nothing caught", async () => {
    const lines = loggedLines()
    await onRequestError(
      Object.assign(new Error(`No answer from ${DATABASE_URL}`), {
        digest: "123",
      }),
      {
        path: "/journal?before=private",
        method: "GET",
        headers: { "x-vercel-id": "cle1::made-up-2", cookie: "private" },
      },
      {
        routerKind: "App Router",
        routePath: "/(app)/journal/page",
        routeType: "render",
        revalidateReason: undefined,
      }
    )
    expect(lines()).toEqual([
      {
        event: "request_error",
        route: "/journal",
        method: "GET",
        requestId: "cle1::made-up-2",
        doing: "answering, and nothing caught it",
        causes: [{ name: "Error", message: "No answer from [hidden]" }],
        file: "/(app)/journal/page",
        kind: "render",
        digest: "123",
      },
    ])
  })
})
