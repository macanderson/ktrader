/** What a thread that trades makes of the answers of a package, and when it asks. Times are made up. */
import type { LiveEventOf } from "@ktrader/core"
import { expect, describe, it } from "vitest"

import {
  ASK_AGAIN_MS,
  ASK_EVERY_MS,
  NO_ODDS_MS,
  OLDEST_ODDS_MS,
  PackageOdds,
  READINGS_KEPT,
} from "./package-odds"
import type {
  PackageAsk,
  PackageNews,
  PackageSays,
  SeenOdds,
} from "./package-odds"
import { market, OPEN } from "./testing/bench"

const MODEL = "sample-1"
const spec = market({ ticker: "A" })
const GOOD: PackageSays = { modelVersion: MODEL, model: 0.7, blended: 0.6 }
const reading = (ts: number, coin?: string): LiveEventOf<"index"> => ({
  type: "index",
  ...(coin !== undefined && { coin }),
  tick: { ts, value: 50_000, source: "official" },
})

/** One thread that trades, and the far end of its wire. */
function thread() {
  const asks: PackageAsk[] = []
  const heard: PackageAsk["index"][] = []
  let hear: (news: PackageNews) => void = () => undefined
  const odds = new PackageOdds(
    {
      post: (news) => {
        if (news.kind === "ask") asks.push(news)
        if (news.kind === "heard") heard.push(news.index)
      },
      onNews: (listener) => {
        hear = listener
      },
    },
    "me"
  )
  let now = OPEN + 30_000
  let woken = 0
  return {
    odds,
    asks,
    heard,
    get woken() {
      return woken
    },
    get now() {
      return now
    },
    look(version = MODEL): SeenOdds {
      const prices = { bid: 4_000, ask: 4_200, bidQty: 100, askQty: 100 }
      return odds.oddsOf(
        { ts: now, spec, ...prices, quoteAgeMs: 50 },
        version,
        () => woken++
      )
    },
    wait(ms: number) {
      now += ms
    },
    /** The package answers the last question, or says it to another thread. */
    answer(says: PackageSays, to = "me") {
      const { now: asked, minuteTs, spec: about } = asks.at(-1)!
      const { ticker } = about
      hear({ kind: "answer", to, now: asked, minuteTs, ticker, says })
    },
  }
}

describe("the odds of a package, in a thread that trades", () => {
  it("are none at first, without a word of trouble, and then those of the answer", () => {
    const one = thread()
    expect(one.look()).toEqual({
      ...{ model: null, blended: null, minuteTs: null, problem: null },
    })
    expect(one.asks).toMatchObject([
      { from: "me", now: one.now, spec, index: [] },
    ])
    expect(one.asks[0]?.quote).toMatchObject({
      ...{ ticker: "A", ts: one.now - 50, bid: 4_000, ask: 4_200 },
    })
    one.answer(GOOD, "another thread")
    expect(one.look().model).toBeNull()
    one.answer(GOOD)
    expect(one.woken).toBe(1)
    expect(one.look()).toMatchObject({
      model: 0.7,
      blended: 0.6,
      problem: null,
    })
  })

  it("are asked for again soon after an answer, and not while a question waits", () => {
    const one = thread()
    one.look()
    one.wait(ASK_AGAIN_MS - 1)
    one.look()
    expect(one.asks).toHaveLength(1)
    // It can have been lost.
    one.wait(1)
    one.look()
    expect(one.asks).toHaveLength(2)
    one.answer(GOOD)
    one.wait(ASK_EVERY_MS - 1)
    one.look()
    expect(one.asks).toHaveLength(2)
    one.wait(1)
    one.look()
    expect(one.asks).toHaveLength(3)
  })

  it("are none once they are old, and the rule is refused in words when none come for long", () => {
    const one = thread()
    one.look()
    one.answer(GOOD)
    one.wait(OLDEST_ODDS_MS)
    expect(one.look().model).toBe(0.7)
    one.wait(1)
    expect(one.look()).toMatchObject({ model: null, problem: null })
    one.wait(NO_ODDS_MS)
    expect(one.look()).toMatchObject({
      model: null,
      problem: expect.stringContaining("does not answer in time") as string,
    })
    // It goes on by itself once they are back.
    one.answer(GOOD)
    expect(one.look()).toMatchObject({ model: 0.7, problem: null })
  })

  it("are refused in words when the model has none for long", () => {
    const one = thread()
    const silent = { modelVersion: MODEL, model: null, blended: null }
    const problems: (string | null)[] = []
    for (let ms = 0; ms <= NO_ODDS_MS; ms += 1_000) {
      one.look()
      one.answer(silent)
      problems.push(one.look().problem)
      one.wait(1_000)
    }
    expect(problems.slice(0, -1).every((problem) => problem === null)).toBe(
      true
    )
    expect(problems.at(-1)).toContain("has no odds for A right now")
    one.answer({ ...silent, why: "the index is old" })
    expect(one.look().problem).toContain("right now: the index is old.")
  })

  it("are refused at once for another model than the rule was made for, and when the package cannot be used", () => {
    const one = thread()
    one.look("sample-2")
    one.answer(GOOD)
    expect(one.look("sample-2")).toMatchObject({
      ...{ model: null, blended: null },
      problem: expect.stringContaining(
        "made for the model sample-2, and the package on this server has sample-1"
      ) as string,
    })
    // Whoever wants the model that is there goes on.
    expect(one.look().model).toBe(0.7)
    one.wait(ASK_EVERY_MS)
    one.look()
    one.answer({ problem: "It is not installed here." })
    expect(one.look()).toMatchObject({
      ...{ model: null, problem: "It is not installed here." },
    })
  })

  it("come with every reading since the last question, and say which minute is in them", () => {
    const one = thread()
    // Before the first question nobody wants any.
    one.odds.hear(reading(OPEN))
    one.look()
    expect(one.asks[0]).toMatchObject({ index: [], minuteTs: null })
    one.answer(GOOD)
    one.wait(ASK_EVERY_MS)
    const heard = [
      reading(OPEN + 59_000, "BTC"),
      reading(OPEN + 60_000),
      reading(OPEN + 121_000, "ETH"),
    ]
    for (const event of heard) one.odds.hear(event)
    one.look()
    expect(one.asks[1]).toMatchObject({ index: heard, minuteTs: OPEN + 60_000 })
    one.answer(GOOD)
    expect(one.look().minuteTs).toBe(OPEN + 60_000)
    // A new minute is worth a look, and the same one again is not.
    expect(one.woken).toBe(2)
    one.wait(ASK_EVERY_MS)
    one.look()
    expect(one.asks[2]?.index).toEqual([])
    one.answer(GOOD)
    expect(one.woken).toBe(2)
  })

  it("send the readings without a question when none goes out for long, so that none is missing", () => {
    const one = thread()
    one.look()
    const all = Array.from({ length: READINGS_KEPT + 2 }, (_, i) =>
      reading(OPEN + i * 1_000)
    )
    for (const event of all) one.odds.hear(event)
    expect(one.heard).toEqual([all.slice(0, READINGS_KEPT)])
    one.answer(GOOD)
    one.wait(ASK_EVERY_MS)
    one.look()
    expect(one.asks[1]?.index).toEqual(all.slice(READINGS_KEPT))
  })
})
