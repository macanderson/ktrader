import type { ListedBot } from "@ktrader/core/bots/list"
import { addBot, OLD_BOTS, putAway } from "@ktrader/core/bots/list"
import { describe, expect, it } from "vitest"

import { Crew, FIRST_THREAD, PAPER_BOTS_A_THREAD } from "./crew"
import type { CrewNews } from "./crew"

const eth: Omit<ListedBot, "archivedTs"> = {
  id: "b00001",
  name: "Ether",
  side: "real",
  series: "KXETH15M",
  share: 4_000,
  version: null,
  createdTs: 1,
}
const list = { bots: addBot(OLD_BOTS, eth), changed: { b00002: 7 } }
const [old] = OLD_BOTS as [ListedBot]

/** Three threads: what one posts, both others hear. */
function threads(): [Crew, Crew, Crew] {
  const crews: Crew[] = []
  const from = (at: number) => (news: CrewNews) => {
    // As between threads, a copy arrives.
    for (const [other, crew] of crews.entries())
      if (other !== at) crew.hear(structuredClone(news))
  }
  for (const at of [0, 1, 2]) crews.push(new Crew(from(at)))
  return crews as [Crew, Crew, Crew]
}

describe("a crew", () => {
  it("knows the list and what each bot says in every thread", () => {
    const [first, one, two] = threads()
    first.read(list)
    one.say("real", {
      isOn: false,
      series: ["KXSOL15M", "KXBTC15M"],
      account: 3,
    })
    for (const crew of [first, one, two]) {
      expect(crew.bots.map(({ id }) => id)).toEqual(["real", "paper", "b00001"])
      expect(crew.claims()).toEqual([
        {
          id: "real",
          share: 6_000,
          isOn: false,
          series: ["KXBTC15M", "KXSOL15M"],
          account: 3,
        },
        // It has said nothing yet, so its share counts as in use.
        { id: "b00001", share: 4_000, isOn: true, series: ["KXETH15M"] },
      ])
    }
  })

  it("tells a thread that begins later what it knows at first hand", () => {
    const heard: CrewNews[] = []
    const post = (news: CrewNews): void => void heard.push(news)
    const [reader, trader, late] = [new Crew(post), new Crew(post), new Crew()]
    reader.read(list)
    trader.hear({ kind: "list", list, threads: {} })
    trader.say("real", { isOn: false, series: ["KXBTC15M"], account: 0 })
    reader.hear({
      kind: "word",
      id: "real",
      isOn: false,
      series: ["KXBTC15M"],
      account: 0,
    })
    heard.length = 0
    for (const crew of [reader, trader]) crew.hear({ kind: "ask" })
    // One thing from each: a second one would pass on what may be old by then.
    expect(heard.map(({ kind }) => kind)).toEqual(["list", "word"])
    for (const news of heard) late.hear(news)
    expect(late.list).toEqual(list)
    expect(late.claims()).toEqual(reader.claims())
  })

  it("knows in every thread what the bots with real money trade by", () => {
    const [first, one, late] = threads()
    first.read(list)
    expect(first.learned()).toEqual([])
    const of = (series: string) => ({
      usual: [series],
      nightly: [],
      nights: ["BTC"],
    })
    const said = { isOn: true, series: ["KXBTC15M"], account: 0 }
    one.say("real", { ...said, learned: of("KXBTC15M") })
    expect(first.learned()).toEqual([of("KXBTC15M")])
    // The capital is shared by what a bot says of its place, and this is none of it.
    expect(first.claims()[0]).not.toHaveProperty("learned")
    // It trades something else at the same exchange from now on.
    one.say("real", { ...said, learned: of("KXBTCD") })
    late.hear({ kind: "word", id: "b00001", ...said, learned: of("KXETH15M") })
    for (const crew of [first, one])
      expect(crew.learned()).toEqual([of("KXBTCD")])
    expect(late.learned()).toEqual([of("KXBTCD"), of("KXETH15M")])
  })

  it("knows in every thread when memory ran out for the process that learns, also in one that begins later", () => {
    const heard: CrewNews[] = []
    const reader = new Crew((news) => void heard.push(news))
    const [trader, late] = [new Crew(), new Crew()]
    reader.read(list)
    reader.sayLearner(5)
    for (const news of heard.splice(0)) trader.hear(news)
    reader.hear({ kind: "ask" })
    for (const news of heard.splice(0)) late.hear(news)
    for (const crew of [reader, trader, late])
      expect(crew.learnerOutOfMemoryTs).toBe(5)
    reader.sayLearner(null)
    for (const news of heard) trader.hear(news)
    expect(trader.learnerOutOfMemoryTs).toBeNull()
  })

  it("passes on where a bot trades and whether it may bring cash there", () => {
    const [first, one, two] = threads()
    first.read(list)
    const cash = { account: 0, shard: 3, bringsCash: true }
    one.say("real", { isOn: true, series: ["KXBTC15M"], ...cash })
    for (const crew of [first, one, two])
      expect(crew.claims()[0]).toMatchObject(cash)
    one.say("real", { isOn: true, series: ["KXBTC15M"], account: 0, shard: 3 })
    expect(two.claims()[0]?.bringsCash).toBeUndefined()
  })

  it("says only what is new", () => {
    const said: CrewNews[] = []
    const crew = new Crew((news) => said.push(news))
    let times = 0
    crew.onNews(() => times++)
    crew.read(list)
    crew.read(structuredClone(list))
    crew.say("real", { isOn: true, series: ["B", "A"], account: 0 })
    crew.say("real", { isOn: true, series: ["A", "B"], account: 0 })
    crew.leave()
    crew.leave()
    expect(said.map(({ kind }) => kind)).toEqual(["list", "word", "leave"])
    expect(times).toBe(2)
    expect(crew.isToldToLeave).toBe(true)
  })

  it("lets one bot with real money trade a series, and every paper bot", () => {
    const [crew] = threads()
    crew.read(list)
    const [ether] = crew.bots.slice(-1) as [ListedBot]
    expect(crew.seriesTaken(old, "KXETH15M")).toContain("Ether trades KXETH15M")
    expect(crew.seriesTaken(old, "KXBTC15M")).toBe(null)
    expect(crew.seriesTaken(ether, "KXETH15M")).toBe(null)
    expect(crew.seriesTaken(ether, "KXBTC15M")).toContain("KXETH15M only")
    const paper = { ...ether, side: "paper" as const }
    expect(crew.seriesTaken(paper, "KXBTC15M")).toBe(null)
  })

  it("fills a thread with paper bots before it needs another, and moves none of them", () => {
    const [first, other] = threads()
    const paper = (i: number) => ({
      ...eth,
      id: `p${i}`,
      name: `Paper ${i}`,
      side: "paper" as const,
      series: null,
      share: null,
    })
    // With the paper bot that is always there, one more than fits in the first thread.
    let bots = list.bots
    for (let i = 1; i <= PAPER_BOTS_A_THREAD; i++) bots = addBot(bots, paper(i))
    first.read({ ...list, bots })
    const last = paper(PAPER_BOTS_A_THREAD)
    for (const crew of [first, other]) {
      expect(crew.threadOf(paper(1))).toBe(FIRST_THREAD)
      expect(crew.threadOf(last)).toBe("paper-2")
      expect(crew.otherThreads.sort()).toEqual(["b00001", "paper-2", "real"])
    }
    // One leaves the first thread. The next one that is added takes its place, and nobody moves.
    bots = putAway(bots, "p1", 5)
    first.read({ ...list, bots })
    expect(other.threadOf(last)).toBe("paper-2")
    first.read({ ...list, bots: addBot(bots, paper(99)) })
    expect(other.threadOf(paper(99))).toBe(FIRST_THREAD)
    expect(other.threadOf(last)).toBe("paper-2")
  })

  it("knows whose commands changed", () => {
    const [crew] = threads()
    crew.read(list)
    expect(crew.hasNewCommands("b00002", 6)).toBe(true)
    expect(crew.hasNewCommands("b00002", 7)).toBe(false)
    // Nothing was noted about it, so its commands are read.
    expect(crew.hasNewCommands("b00001", 7)).toBe(true)
  })
})
