import { afterEach, expect, it, vi } from "vitest"

import { openRoom, openThoughts, shownOf } from "./shown"

afterEach(() => vi.unstubAllEnvs())

it("takes secrets out by their name and by how they look", () => {
  const jwt = `eyJ${"a".repeat(12)}.${"b".repeat(12)}.c`
  const { json } = shownOf({
    apiKey: "abc",
    access_token: "abc",
    log: `Bearer ${"x1".repeat(10)} and ghp_${"a1".repeat(12)} and ${jwt}`,
    url: "postgres://me:hunter2@db.example/x",
    key: "ab12".repeat(8),
    rows: [{ key: "lossToday", tokens: 12, strategyId: "above-98-v2" }],
  })
  expect(json).not.toMatch(/abc|x1x1|ghp_|eyJ|hunter2|ab12/)
  expect(JSON.parse(json)).toMatchObject({
    rows: [{ key: "lossToday", tokens: 12, strategyId: "above-98-v2" }],
  })
})

it("takes out the secrets of this server", () => {
  vi.stubEnv("STELLA_TOKEN", "plain words of the server")
  expect(shownOf("It said plain words of the server.").json).not.toContain(
    "plain"
  )
})

it("cuts what is long, says so, and still sends JSON", () => {
  const rows = Array.from({ length: 9_000 }, (_, index) => ({ index }))
  const names = Object.fromEntries(
    rows.map(({ index }) => [`n${index}`, index])
  )
  for (const value of [{ rows }, "x".repeat(90_000), names]) {
    const { json, isCut } = shownOf(value)
    expect(isCut).toBe(true)
    expect(json.length).toBeLessThanOrEqual(40_000)
    expect(() => JSON.parse(json) as unknown).not.toThrow()
  }
  expect(shownOf(undefined)).toEqual({ json: "null", isCut: false })
})

it("gives every step of a long answer some room, and no answer without end", () => {
  const room = openRoom()
  let all = 0
  for (let step = 0; step < 40; step++) {
    const { json } = shownOf(
      { text: ["x".repeat(3_000)], rows: Array(9_000).fill(step) },
      room.letters
    )
    expect(json.length).toBeGreaterThan(100)
    room.take(json)
    all += json.length
  }
  expect(all).toBeLessThan(300_000)
})

it("takes a secret out of a thought that comes in pieces", () => {
  vi.stubEnv("STELLA_TOKEN", "plain words of the server")
  const text = `I read:\nplain words of the server\n-----BEGIN PRIVATE KEY-----\nabcd\nefgh\n-----END PRIVATE KEY-----\nThen ghp_${"a1".repeat(12)}, and so on`
  const sent: string[] = []
  const thoughts = openThoughts((piece) => sent.push(piece))
  for (const piece of text.match(/[^]{1,5}/g) ?? []) thoughts.add(piece)
  // What is whole is shown while it still thinks.
  expect(sent[0]).toBe("I read:\n")
  thoughts.end()
  thoughts.end()
  expect(sent.join("")).toBe(
    "I read:\n[hidden]\n[hidden]\nThen [hidden], and so on"
  )
})
