import { afterEach, expect, it, vi } from "vitest"

import { shownOf } from "./shown"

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
