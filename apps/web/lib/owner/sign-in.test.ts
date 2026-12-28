import { describe, expect, it, vi } from "vitest"

import { signIn } from "./sign-in"
import { MADE_UP_KEY } from "./testing"

describe("signIn", () => {
  it("posts the key to the session address and says when it was taken", async () => {
    const send = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ ok: true }))
    )
    expect(await signIn(MADE_UP_KEY, send)).toEqual({ ok: true })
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
    })
  })
})
