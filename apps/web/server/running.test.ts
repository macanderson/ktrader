import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import * as onVercel from "@vercel/functions"
import * as next from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { VERCEL_SIGNS } from "../lib/owner/lock"

import {
  getDeadline,
  stopping,
  waitUntil,
  whileRead,
  whileRunning,
} from "./running"
import { loggedLines } from "./testing"

vi.mock("@vercel/functions", () => ({
  getDeadline: vi.fn(() => new Date(1_000)),
  waitUntil: vi.fn(),
}))
vi.mock("next/server", () => ({ after: vi.fn() }))

const forget = (): void => {
  delete (globalThis as { ktraderStopping?: AbortSignal }).ktraderStopping
}
/** Who listens for SIGTERM. Node's types only know the listeners of a worker. */
const listening = (): unknown[] => process.listeners("SIGTERM")
let before: unknown[] = []
const newListeners = () => listening().filter((one) => !before.includes(one))

beforeEach(() => {
  forget()
  before = listening()
  for (const name of VERCEL_SIGNS) vi.stubEnv(name, "")
})
afterEach(() => {
  for (const listener of newListeners())
    process.removeListener("SIGTERM", listener as () => void)
  forget()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

/** What our listeners hear. The test runner's own are left alone. */
const tellToStop = (): void => {
  for (const listener of newListeners()) (listener as () => void)()
}

function asked() {
  const caller = new AbortController()
  return {
    hangUp: () => caller.abort(),
    request: new Request("https://ktrader.test/api/x", {
      signal: caller.signal,
    }),
  }
}

describe("on our own server", () => {
  it("has no deadline", () => {
    expect(getDeadline()).toBeUndefined()
    expect(onVercel.getDeadline).not.toHaveBeenCalled()
  })

  it("hands work to Next.js, which waits for it when the server stops", async () => {
    let finish = (): void => undefined
    waitUntil(new Promise<void>((resolve) => (finish = resolve)))
    expect(onVercel.waitUntil).not.toHaveBeenCalled()
    const [kept] = vi.mocked(next.after).mock.calls[0] ?? []
    let isOver = false
    void Promise.resolve(kept as Promise<unknown>).then(() => (isOver = true))
    await Promise.resolve()
    expect(isOver).toBe(false)
    finish()
    await vi.waitFor(() => expect(isOver).toBe(true))
  })

  it("logs the error of such work, without a secret in it, and never throws it", async () => {
    vi.stubEnv("CRON_SECRET", "a-made-up-secret")
    const lines = loggedLines()
    waitUntil(Promise.reject(new Error("Refused a-made-up-secret.")))
    const [kept] = vi.mocked(next.after).mock.calls[0] ?? []
    await expect(kept).resolves.toBeUndefined()
    expect(lines()).toMatchObject([
      {
        doing: "doing what goes on after the answer",
        causes: [{ message: "Refused [hidden]." }],
      },
    ])
  })

  it("does the work outside a request too", async () => {
    vi.mocked(next.after).mockImplementationOnce(() => {
      throw new Error("`after` was called outside a request scope.")
    })
    const lines = loggedLines()
    waitUntil(Promise.reject(new Error("down")))
    await vi.waitFor(() => expect(lines()).toHaveLength(1))
  })

  it("ends a stream when the reader has gone or the server stops", () => {
    const one = asked()
    const signal = whileRead(one.request)
    expect(signal.aborted).toBe(false)
    one.hangUp()
    expect(signal.aborted).toBe(true)

    const other = whileRead(asked().request)
    expect(other.aborted).toBe(false)
    tellToStop()
    expect(other.aborted).toBe(true)
  })

  it("lets a job go on when its caller hangs up, and stops it with the server", () => {
    const { request, hangUp } = asked()
    const signal = whileRunning(request)
    hangUp()
    expect(signal.aborted).toBe(false)
    tellToStop()
    expect(signal.aborted).toBe(true)
  })

  it("listens once, however many ask", () => {
    expect(stopping()).toBe(stopping())
    expect(newListeners()).toHaveLength(1)
  })
})

describe.each(VERCEL_SIGNS)("with %s", (sign) => {
  beforeEach(() => vi.stubEnv(sign, "1"))

  it("asks Vercel, as before", () => {
    const work = Promise.resolve()
    waitUntil(work)
    expect(vi.mocked(onVercel.waitUntil).mock.calls).toEqual([[work]])
    expect(next.after).not.toHaveBeenCalled()
    expect(getDeadline()).toEqual(new Date(1_000))
  })

  it("goes by the request alone and listens to no signal", () => {
    const { request } = asked()
    expect(whileRead(request)).toBe(request.signal)
    expect(whileRunning(request)).toBe(request.signal)
    expect(stopping().aborted).toBe(false)
    expect(newListeners()).toHaveLength(0)
  })
})

it("is the only file that asks @vercel/functions", () => {
  const root = join(import.meta.dirname, "..")
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
    (path) =>
      /\.tsx?$/.test(path) && !/(^|\/)(node_modules|\.next)\//.test(path)
  )
  expect(files.length).toBeGreaterThan(100)
  expect(
    files.filter((path) =>
      /from "@vercel\/functions/.test(readFileSync(join(root, path), "utf8"))
    )
  ).toEqual(["server/running.test.ts", "server/running.ts"])
})
