/**
 * How long a price of an exchange would take to get a look: the samples, and that taking
 * them changes nothing that the bot does. All prices are made up.
 */
import type { HeardFrame } from "@ktrader/core/records/reaction"
import { readFrames, readSignals } from "@ktrader/db"
import { kraken } from "@ktrader/feeds/exchanges/kraken"
import { fakeSockets } from "@ktrader/feeds/exchanges/fake-socket"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import { describe, expect, it } from "vitest"

import { FRAME_EVERY_MS, FrameTimes } from "./frame-times"
import { OWNER, ruleWith } from "./testing/bench"
import { LOOK_MS, processWith, START } from "./testing/bot-process"

const DAY = { fromTs: START - 3_600_000, toTs: START + 24 * 3_600_000 }

function sampler() {
  const step = new StepClock(START)
  const kept: HeardFrame[] = []
  const waiting: (() => void)[] = []
  const times = new FrameTimes({
    clock: { now: () => step.now() + 5, after: step.timers.after },
    steady: step.now,
    clockGapMs: () => 5,
    bots: () => [
      {
        wouldLook: (begins) => waiting.push(begins),
        keep: (one) => kept.push(one),
      },
    ],
  })
  return { step, kept, waiting, times }
}

describe("the samples", () => {
  it("time the first price after each timer, and no other", () => {
    const { step, kept, waiting, times } = sampler()
    times.hear()
    expect(waiting).toHaveLength(0)
    step.runUntil(START + FRAME_EVERY_MS)
    for (let n = 0; n < 50; n++) times.hear()
    expect(waiting).toHaveLength(1)
    step.runUntil(START + FRAME_EVERY_MS + 12)
    waiting[0]!()
    expect(kept).toEqual([
      {
        ts: START + FRAME_EVERY_MS + 5,
        ...{ lateMs: 0, waitMs: 12, clockGapMs: 5 },
      },
    ])
  })

  it("say how late the thread was", () => {
    const { step, kept, waiting, times } = sampler()
    step.runUntil(START + FRAME_EVERY_MS - 10)
    step.stall(90)
    step.runUntil(step.now())
    times.hear()
    waiting[0]!()
    expect(kept).toMatchObject([{ lateMs: 80, waitMs: 0 }])
  })

  it("fall on other seconds of the minute each time", () => {
    const seconds = new Set(
      Array.from({ length: 60 }, (_, n) => (n * FRAME_EVERY_MS) % 60_000)
    )
    expect(seconds.size).toBe(60)
  })

  it("end with the bot", () => {
    const { step, waiting, times } = sampler()
    step.runUntil(START + FRAME_EVERY_MS)
    times.stop()
    times.hear()
    step.runUntil(START + 3 * FRAME_EVERY_MS)
    times.hear()
    expect(waiting).toHaveLength(0)
  })
})

/** A paper bot that buys once a minute for some minutes, with a line to an exchange that speaks or does not. */
async function traded(speaks: boolean) {
  const bot = processWith({})
  await bot.arm({
    plan: {
      kind: "rule",
      rule: ruleWith({ every: 60, maxEntries: 13 }),
      ...{ counted: false, checksum: null },
    },
  })
  await bot.run(LOOK_MS)
  const { WebSocket, made } = fakeSockets()
  const quotes: unknown[] = []
  const watch = bot.hubs[0]!.watchExchanges!({
    exchanges: [kraken],
    WebSocket,
    now: bot.now,
    onQuote: (quote) => quotes.push(quote),
  })
  for (let n = 0; n < 4 * 300; n++) {
    await bot.run(LOOK_MS)
    if (speaks)
      made[0]!.say({
        channel: "ticker",
        data: [
          {
            timestamp: new Date(bot.now()).toISOString(),
            ...{ bid: 60_000, ask: 60_001, last: 60_000 },
          },
        ],
      })
  }
  watch.stop()
  bot.signals.emit("SIGTERM")
  while (bot.code === null) await bot.run(LOOK_MS)
  const paper = { ...OWNER, side: "paper" } as const
  const lines = (await readSignals(bot.store, paper, 1, 1_000)).map(
    ({ line }) => line
  )
  return { bot, quotes, lines, paper }
}

it("are taken from real prices of a bot that runs, go along with its turns, and change no order", async () => {
  const [quiet, heard] = [await traded(false), await traded(true)]
  const frames = await readFrames(heard.bot.store, heard.paper, DAY)
  // Five minutes, one every 37 seconds.
  expect(frames).toHaveLength(8)
  for (const { lateMs, waitMs, clockGapMs } of frames) {
    expect({ lateMs, clockGapMs }).toEqual({ lateMs: 0, clockGapMs: 0 })
    expect(waitMs).toBeLessThanOrEqual(20)
  }
  expect(await readFrames(quiet.bot.store, quiet.paper, DAY)).toEqual([])
  // The hub still gets every price.
  expect(heard.quotes).toHaveLength(1_200)

  const bare = (lines: typeof heard.lines) =>
    JSON.parse(
      JSON.stringify(lines).replaceAll(/"(runId|clientId)":"[^"]*"/g, '"id":0')
    ) as unknown
  expect(heard.lines.some(({ kind }) => kind === "order")).toBe(true)
  expect(bare(heard.lines)).toEqual(bare(quiet.lines))
  // Each order of a paper bot says when its look began, and no exchange says when it came.
  for (const line of heard.lines)
    if (line.kind === "order") {
      expect(line.times?.lookTs).toBeLessThanOrEqual(line.times?.sentTs ?? 0)
      expect(line.times).not.toHaveProperty("exchangeTs")
    }
}, 60_000)
