import { describe, expect, it } from "vitest"

import {
  addJudged,
  JUDGED_MS,
  signTestOf,
  startJudged,
  verdictOf,
} from "./sign-test"
import type { JudgedAlarm } from "./sign-test"

const DAY = 86_400_000
const FROM = Date.UTC(2026, 11, 31)

describe("what came after an alarm", () => {
  const round = { count: 2, sum: 0.5, weight: 3 }

  it("is summed up over the rounds of the 56 days after it, and no other", () => {
    const at = [FROM, FROM + 10 * DAY].map(startJudged)
    const after = [
      FROM,
      FROM + 1,
      FROM + 11 * DAY,
      FROM + JUDGED_MS,
      FROM + JUDGED_MS + 1,
    ].reduce((alarms, ts) => addJudged(alarms, ts, round), at)
    expect(after).toEqual([
      { ts: FROM, count: 6, sum: 1.5, weight: 9 },
      { ts: FROM + 10 * DAY, count: 6, sum: 1.5, weight: 9 },
    ])
    expect(addJudged(after, FROM + 12 * DAY, null)).toEqual(after)
  })

  it("makes an alarm of the results false when the orders made nothing or more", () => {
    const made = (sum: number, count = 30, isOver = true) =>
      verdictOf("results", { count, sum, weight: 40 }, isOver)
    expect([made(0), made(0.01), made(-0.01)]).toEqual([
      "false",
      "false",
      "right",
    ])
    expect([made(1, 29), made(1, 30, false)]).toEqual(["open", "open"])
  })

  it("makes an alarm of the odds false when the results lie no nearer to the price", () => {
    const nearer = (sum: number, count = 300) =>
      verdictOf("odds", { count, sum, weight: 2 }, true)
    expect([nearer(0), nearer(-0.1), nearer(0.1)]).toEqual([
      "false",
      "false",
      "right",
    ])
    expect(nearer(-1, 299)).toBe("open")
    // Our odds were the price every time: nobody can say where the results lie.
    expect(verdictOf("odds", { count: 300, sum: 0, weight: 0 }, true)).toBe(
      "open"
    )
  })
})

describe("the test of a sign", () => {
  const alarm = (
    about: string,
    day: number,
    verdict: JudgedAlarm["verdict"]
  ): JudgedAlarm => ({
    about,
    ts: FROM + day * DAY,
    verdict,
    knownTs: FROM + (day + 57) * DAY,
  })
  const test = (alarms: JudgedAlarm[], within = JUDGED_MS) =>
    signTestOf(alarms, FROM, within)

  it("is failed by two false alarms, from the moment on which the second was known", () => {
    const one = [alarm("ETH", 3, "false"), alarm("SOL", 4, "right")]
    expect(test(one)).toEqual({
      falseAlarms: 1,
      rightAlarms: 1,
      openAlarms: 0,
      endsTs: Date.UTC(2027, 11, 31),
      failedTs: null,
    })
    expect(test([...one, alarm("SOL", 90, "false")])).toMatchObject({
      falseAlarms: 2,
      failedTs: FROM + 147 * DAY,
    })
  })

  it("counts alarms on one series that are near each other once, and as false when one of them is", () => {
    const near = [
      alarm("ETH", 3, "right"),
      alarm("ETH", 20, "false"),
      alarm("ETH", 58, "false"),
    ]
    expect(test(near)).toMatchObject({ falseAlarms: 1, rightAlarms: 0 })
    // 56 days after the first of them it is another one.
    expect(test([...near, alarm("ETH", 59, "false")])).toMatchObject({
      falseAlarms: 2,
    })
    expect(test(near, 0)).toMatchObject({ falseAlarms: 2, rightAlarms: 1 })
  })

  it("leaves open ones out, and every alarm outside its first twelve months", () => {
    const others = [
      alarm("ETH", -1, "false"),
      alarm("ETH", 200, "open"),
      alarm("ETH", 365, "false"),
      alarm("SOL", 364, "false"),
    ]
    expect(test(others)).toMatchObject({
      falseAlarms: 1,
      openAlarms: 1,
      failedTs: null,
    })
  })
})
