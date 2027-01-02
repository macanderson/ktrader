import { describe, expect, it, vi } from "vitest"

import {
  askForLink,
  isSignedInNow,
  pressLink,
  signIn,
  typeCode,
} from "./sign-in"
import { MADE_UP_KEY } from "./testing"

describe("signIn", () => {
  it("posts the key to the session address and says when it was taken", async () => {
    const send = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ ok: true }))
    )
    expect(await signIn(MADE_UP_KEY, send)).toEqual({
      ok: true,
      value: { ok: true },
    })
    expect(send).toHaveBeenCalledExactlyOnceWith("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: MADE_UP_KEY }),
      cache: "no-store",
    })
  })

  it("passes on what the server says about a key it did not take", async () => {
    const send = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json(
          { reason: "wrong_key", error: "That is not the access key." },
          { status: 401 }
        )
      )
    )
    expect(await signIn("wrong", send)).toEqual({
      ok: false,
      problem: "That is not the access key.",
      reason: "wrong_key",
    })
  })

  it("says what to do when the answer has no words", async () => {
    for (const body of [
      "<html>Bad gateway</html>",
      "{}",
      '{"error":""}',
      "null",
    ]) {
      const send = vi.fn<typeof fetch>(() =>
        Promise.resolve(new Response(body, { status: 502 }))
      )
      expect(await signIn(MADE_UP_KEY, send), body).toEqual({
        ok: false,
        problem:
          "The server could not sign you in (502). Try again in a moment.",
        reason: null,
      })
    }
  })

  it("says so when the server does not answer, without rejecting", async () => {
    const send = vi.fn<typeof fetch>(() =>
      Promise.reject(new TypeError("Failed to fetch"))
    )
    expect(await signIn(MADE_UP_KEY, send)).toEqual({
      ok: false,
      problem:
        "The server did not answer. Check the connection, then try again.",
      reason: null,
    })
  })
})

describe("signing in by mail", () => {
  it("sends each secret in the body, and never in an address", async () => {
    const send = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ kind: "code", code: "123456" }))
    )
    await askForLink("ruth@example.com", send)
    await pressLink("a-token", send)
    expect(await typeCode("123 456", send)).toEqual({
      ok: true,
      value: { kind: "code", code: "123456" },
    })
    expect(send.mock.calls.map(([path, init]) => [path, init?.body])).toEqual([
      ["/api/session/email", '{"email":"ruth@example.com"}'],
      ["/api/session/link", '{"token":"a-token"}'],
      ["/api/session/code", '{"code":"123 456"}'],
    ])
  })

  it("knows whether this browser is signed in by now", async () => {
    const answers = (status: number) =>
      isSignedInNow(() => Promise.resolve(new Response(null, { status })))
    expect(await answers(200)).toBe(true)
    expect(await answers(401)).toBe(false)
    expect(
      await isSignedInNow(() => Promise.reject(new TypeError("offline")))
    ).toBe(false)
  })
})
