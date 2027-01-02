import { afterEach, describe, expect, it, vi } from "vitest"

import type { PageLike } from "./leave"
import { leaveForSignIn, watchSession } from "./leave"

const pageAt = (pathname: string, search = "") => {
  const assign = vi.fn<(url: string | URL) => void>()
  const events = new EventTarget()
  const page: PageLike = {
    location: { pathname, search, assign },
    addEventListener: (type, listener, options) =>
      events.addEventListener(type, listener, options),
  }
  /** The browser puts another page in its place. */
  const hide = () => events.dispatchEvent(new Event("pagehide"))
  return { page, assign, hide }
}

afterEach(() => {
  vi.useRealTimers()
})

describe("leaveForSignIn", () => {
  it("goes to the sign-in page, which leads back to this one", () => {
    const { page, assign } = pageAt("/journal", "?day=2026-12-28")
    leaveForSignIn(page)
    expect(assign).toHaveBeenCalledExactlyOnceWith(
      "/sign-in?next=%2Fjournal%3Fday%3D2026-12-28"
    )
  })

  it("asks for no way back from the first page", () => {
    const { page, assign } = pageAt("/")
    leaveForSignIn(page)
    expect(assign).toHaveBeenCalledExactlyOnceWith("/sign-in")
  })

  it("stays where it is on the sign-in page, so that it never loads itself over and over", () => {
    const { page, assign } = pageAt("/sign-in", "?next=%2Fbot")
    leaveForSignIn(page)
    expect(assign).not.toHaveBeenCalled()
  })

  it("stays on the page behind the link of a mail, which would lose the link", () => {
    const { page, assign } = pageAt("/sign-in/link")
    leaveForSignIn(page)
    expect(assign).not.toHaveBeenCalled()
  })

  it("starts once, however many requests are refused, so that no start cancels the one before", async () => {
    const { page, assign } = pageAt("/levels")
    const refused = watchSession(
      () => Promise.resolve(new Response(null, { status: 401 })),
      page
    )
    leaveForSignIn(page)
    await Promise.all([refused("/api/settings"), refused("/api/bot")])
    expect(assign).toHaveBeenCalledExactlyOnceWith("/sign-in?next=%2Flevels")
  })

  it("leaves again when the browser brings the page back and the session is still over", () => {
    const { page, assign, hide } = pageAt("/levels")
    leaveForSignIn(page)
    hide()
    leaveForSignIn(page)
    expect(assign).toHaveBeenCalledTimes(2)
  })

  it("tries again after half a minute when the loading was stopped and the page is still here", () => {
    vi.useFakeTimers()
    const { page, assign } = pageAt("/levels")
    leaveForSignIn(page)
    vi.advanceTimersByTime(29_000)
    leaveForSignIn(page)
    expect(assign).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1_000)
    leaveForSignIn(page)
    expect(assign).toHaveBeenCalledTimes(2)
  })
})

describe("watchSession", () => {
  const answering = (status: number) =>
    vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ status }, { status }))
    )

  it("hands on every answer as it came, with what was asked", async () => {
    const send = answering(200)
    const { page, assign } = pageAt("/bot")
    const init = { method: "POST", body: "{}" }
    const response = await watchSession(send, page)("/api/bot/commands", init)
    expect(send).toHaveBeenCalledExactlyOnceWith("/api/bot/commands", init)
    expect(await response.json()).toEqual({ status: 200 })
    expect(assign).not.toHaveBeenCalled()
  })

  it("leaves for the sign-in page when the session has ended, and still hands on the answer", async () => {
    const { page, assign } = pageAt("/bot")
    const response = await watchSession(answering(401), page)("/api/bot")
    expect(response.status).toBe(401)
    expect(assign).toHaveBeenCalledExactlyOnceWith("/sign-in?next=%2Fbot")
  })

  it("stays for every other refusal and failure", async () => {
    for (const status of [400, 403, 404, 409, 500, 503]) {
      const { page, assign } = pageAt("/bot")
      await watchSession(answering(status), page)("/api/bot")
      expect(assign, String(status)).not.toHaveBeenCalled()
    }
  })

  it("lets a request that never got an answer fail as it did", async () => {
    const { page, assign } = pageAt("/bot")
    const send = vi.fn<typeof fetch>(() =>
      Promise.reject(new TypeError("Failed to fetch"))
    )
    await expect(watchSession(send, page)("/api/bot")).rejects.toThrow(
      "Failed to fetch"
    )
    expect(assign).not.toHaveBeenCalled()
  })
})
