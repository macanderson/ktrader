import { expect, it } from "vitest"

import {
  ALL_EXPERIMENTS,
  beforeIn,
  changesPath,
  experimentPath,
  experimentsAsked,
  experimentsPath,
  isPractice,
} from "./address"

const paramsOf = (path: string): Record<string, string> =>
  Object.fromEntries(new URL(path, "https://ktrader.test").searchParams)

it("reads back what it wrote", () => {
  const asked = {
    text: "65¢ & more",
    subject: "sample-rule",
    status: "done",
    partOf: "sample-study",
    before: "MTIzOmE",
  } as const
  const path = experimentsPath(asked, true)
  expect(experimentsAsked(paramsOf(path))).toEqual(asked)
  expect(isPractice(paramsOf(path))).toBe(true)
  expect(experimentsPath()).toBe("/research")
  expect(beforeIn(paramsOf(changesPath("MTIzOmE")))).toBe("MTIzOmE")
  expect(experimentPath("sample-exit")).toBe(
    "/research/experiments/sample-exit"
  )
})

it("stays in the Lab when the list is shown there", () => {
  expect(experimentsPath({ subject: "sample-rule" }, false, "/lab")).toBe(
    "/lab?subject=sample-rule"
  )
  expect(experimentPath("sample-exit", true, "/lab")).toBe(
    "/lab/experiments/sample-exit?practice="
  )
})

it("takes anything unknown for no filter", () => {
  expect(
    experimentsAsked({
      text: "  ",
      subject: "Not a Subject",
      state: "finished",
      study: "No Study",
      before: ["a", "b"],
    })
  ).toEqual(ALL_EXPERIMENTS)
  expect(experimentsAsked({ text: "a".repeat(900) }).text).toHaveLength(200)
  expect(isPractice({})).toBe(false)
})
