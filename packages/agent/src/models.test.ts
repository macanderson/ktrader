import { describe, expect, it } from "vitest"

import {
  CANDIDATES,
  catalog,
  gradeFor,
  offersFrom,
  type Offer,
  parseCandidates,
  rank,
} from "./models"

const row = (id: string, prompt: string, completion: string, more = {}) => ({
  id,
  context_length: 200_000,
  pricing: { prompt, completion },
  supported_parameters: ["tools"],
  ...more,
})
const offer = (id: string, grade: 1 | 2 | 3, input: number): Offer => ({
  id,
  grade,
  price: { input, cached: input / 10, output: input * 5 },
  context: 200_000,
})
const ids = (offers: readonly Offer[]) => offers.map(({ id }) => id)

describe("the choice of a model", () => {
  const offers = [
    offer("best/dear", 3, 5e-6),
    offer("good/cheap", 2, 1e-7),
    offer("good/dear", 2, 1e-6),
    offer("plain/cheap", 1, 5e-8),
  ]
  it("takes the cheapest that is good enough, a better one included", () => {
    expect(ids(rank(offers, { grade: 1, tokens: 5_000 }))).toEqual([
      "plain/cheap",
      "good/cheap",
      "good/dear",
      "best/dear",
    ])
    expect(rank(offers, { grade: 2, tokens: 5_000 })[0]?.id).toBe("good/cheap")
    expect(rank(offers, { grade: 3, tokens: 5_000 })[0]?.id).toBe("best/dear")
  })
  it("tries a weaker one only when nothing better is left", () => {
    expect(ids(rank(offers, { grade: 3, tokens: 5_000 })).slice(1)).toEqual([
      "good/dear",
      "good/cheap",
      "plain/cheap",
    ])
  })
  it("counts what the provider still has of the prompt", () => {
    expect(
      rank(offers, { grade: 1, tokens: 50_000, held: "good/cheap" })[0]?.id
    ).toBe("good/cheap")
  })
  it("leaves out a model that the request does not fit into", () => {
    expect(rank(offers, { grade: 1, tokens: 190_000 })).toEqual([])
  })
})

it("reads prices and leaves out what is gone or cannot call tools", () => {
  const list = [
    { id: "a/one", grade: 1 as const },
    { id: "a/two", grade: 1 as const },
    { id: "a/three", grade: 1 as const },
  ]
  const answer = {
    data: [
      row("a/one", "0.0000001", "0.0000005"),
      row("a/two", "0", "0", { supported_parameters: ["temperature"] }),
      row("other/model", "0", "0"),
    ],
  }
  expect(offersFrom(answer, list)).toEqual([
    {
      id: "a/one",
      grade: 1,
      price: { input: 1e-7, cached: 1e-7, output: 5e-7 },
      context: 200_000,
    },
  ])
  expect(offersFrom("nonsense", list)).toEqual([])
})

it("goes on without prices and asks again later", async () => {
  let now = 0
  let works = false
  let asked = 0
  const read = catalog([{ id: "a/one", grade: 1 }], {
    now: () => now,
    fetch: () => {
      asked++
      return works
        ? Promise.resolve(Response.json({ data: [row("a/one", "1", "1")] }))
        : Promise.reject(new Error("down"))
    },
  })
  expect((await read())[0]?.price).toBeNull()
  await read()
  expect(asked).toBe(1)
  now = 61_000
  works = true
  expect((await Promise.all([read(), read()]))[1][0]?.price?.input).toBe(1)
  expect(asked).toBe(2)
})

it("starts simple questions on a cheap model and design work on a better one", () => {
  expect(gradeFor("Is the bot on?")).toBe(1)
  expect(gradeFor("Turn on the live money bot")).toBe(1)
  expect(
    gradeFor("Chart bitcoin for the last 6 hours with a 20 bar average")
  ).toBe(1)
  expect(gradeFor("Design a strategy that fades big moves")).toBe(2)
  expect(gradeFor("Why is the paper bot losing?")).toBe(2)
})

it("reads a list of models from the settings", () => {
  expect(parseCandidates("a/b-1.2:1, c/d:free:3")).toEqual([
    { id: "a/b-1.2", grade: 1 },
    { id: "c/d:free", grade: 3 },
  ])
  expect(parseCandidates("a/b")).toBeNull()
  expect(parseCandidates("a/b:4")).toBeNull()
  expect(CANDIDATES.every(({ id }) => parseCandidates(`${id}:1`))).toBe(true)
})
