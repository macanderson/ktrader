import { generateKeyPairSync } from "node:crypto"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { MarketBars } from "@ktrader/core/backtest"
import { bookOf } from "@ktrader/core/factory/book"
import type {
  FreezeLine,
  JudgeLine,
  ReadingLine,
} from "@ktrader/core/factory/book"
import {
  PROGRAM_BATCH,
  PROGRAM_JUDGE_FORM,
} from "@ktrader/core/factory/settings"
import { fairMarkets } from "@ktrader/core/sim/testing"
import { memoryStore } from "@ktrader/db"
import { publishDataset, saveShard } from "@ktrader/db/documents"
import { beforeAll, describe, expect, it } from "vitest"

import { backtestHistory } from "../jobs/backtest-history"
import { readFirst, readForward, readMarkets } from "./judge"
import type { JudgeSetup, Start } from "./judge"
import { openNumbers } from "./numbers-seal"
import type { Sealed } from "./numbers-seal"
import { witness } from "./witness"

const DAY = 86_400_000
const FIRST = Date.UTC(2026, 0, 1)
const DAYS = 46
const BOOK = { form: PROGRAM_JUDGE_FORM, ...PROGRAM_BATCH }

/** Every 30 minutes, so that the days are quickly read. In these days the leader wins far too often. */
const markets = fairMarkets({
  seed: 3,
  count: DAYS * 48,
  bars: 15,
  stepMs: 60_000,
}).map((market, n): MarketBars => {
  const openTs = FIRST + n * 30 * 60_000
  const leads = (market.bid[6] ?? 0) >= 5_000
  return {
    ...market,
    ticker: `GOOD-${n.toString()}`,
    openTs,
    closeTs: openTs + 15 * 60_000,
    result: n % 4 === 0 ? market.result : leads ? "yes" : "no",
  }
})

const folder = mkdtempSync(join(tmpdir(), "judge-test-"))
/** Buys the side that leads (or trails) at the end of minute `minute`. */
const program = (
  name: string,
  minute: number,
  side: "leads" | "trails"
): Start => {
  const path = join(folder, `${name}.mjs`)
  writeFileSync(
    path,
    `import { createInterface } from "node:readline"
const quotes = new Map()
for await (const line of createInterface({ input: process.stdin })) {
  const { see, decide } = JSON.parse(line)
  if (see) for (const one of see.bars) quotes.set(one.ticker, one)
  if (!decide) continue
  const { bar, bid, ask } = quotes.get(decide.ticker) ?? {}
  const isYes = bid + ask >= 10000 === ${String(side === "leads")}
  const orders = bar === ${minute.toString()} && decide.isBarEnd && bid && ask
    ? [{ kind: "place", request: { ticker: decide.ticker, book: isYes ? "bid" : "ask", price: isYes ? ask : bid, qty: 100 } }]
    : []
  process.stdout.write(JSON.stringify(orders) + "\\n")
}
`
  )
  return { command: [process.execPath, path] }
}
const python = (name: string, body: string): Start => {
  const path = join(folder, `${name}.py`)
  writeFileSync(path, body)
  return { command: ["python3", "-I", path] }
}

const freeze = (id: string, changes: Partial<FreezeLine> = {}): FreezeLine => ({
  kind: "freeze",
  at: FIRST,
  form: PROGRAM_JUDGE_FORM,
  judge: "0".repeat(40),
  id,
  key: id,
  program: `${id}.mjs`,
  commit: "1".repeat(40),
  parameters: [],
  variables: [],
  trades: ["GOOD"],
  reads: [],
  orders: "take",
  numbers: null,
  warmDays: 0,
  mostContracts: 1,
  pace: { trades: 480, days: 10 },
  openUntil: FIRST + 2 * DAY,
  ...changes,
})

const daysFrom = (first: number, count: number): number[] =>
  Array.from({ length: count }, (_, n) => FIRST + (first + n) * DAY)

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 3072,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
})
let base: JudgeSetup
const days = daysFrom(2, 22)
/** One batch for most of the tests: it takes seconds. */
let first: JudgeLine[]
beforeAll(async () => {
  const store = memoryStore()
  const shards = []
  for (let day = 0; day < DAYS; day++)
    shards.push(
      await saveShard(store, "good", markets.slice(day * 48, (day + 1) * 48))
    )
  await publishDataset(
    store,
    {
      id: "good",
      title: "Made up",
      kind: "updown",
      stepMs: 60_000,
      lockedFrom: FIRST + 365 * DAY,
      source: "Made up.",
    },
    shards
  )
  base = {
    history: backtestHistory(store),
    datasets: { GOOD: "good", KXBTC15M: "good" },
    lines: [
      freeze("leader"),
      freeze("later"),
      freeze("trailer"),
      freeze("crash"),
    ],
    seals: [],
    hasRun: [],
    programs: {
      leader: program("leader", 6, "leads"),
      later: program("later", 7, "leads"),
      trailer: program("trailer", 6, "trails"),
      crash: python(
        "crash",
        "import sys\nsys.stdin.readline()\nprint('[', flush=True)\n"
      ),
    },
    // Stands for the command that shuts a program off.
    wrap: ["env"],
    seconds: 60,
    numbersKey: publicKey,
    isReplay: false,
    share: 0.8,
    now: FIRST + 40 * DAY,
    judge: "2".repeat(40),
  }
  first = await readFirst(
    base,
    ["leader", "trailer", "crash", "later"],
    days,
    5
  )
}, 60_000)

const readingIn = (lines: readonly JudgeLine[]): ReadingLine => {
  const line = lines.find((one) => one.kind === "reading")
  if (line?.kind !== "reading") throw new Error("Nobody was read.")
  return line
}

describe("the first reading", () => {
  it("gives one word, and the numbers to nobody", () => {
    const line = readingIn(first)
    expect(
      Object.fromEntries(line.results.map(({ id, word }) => [id, word]))
    ).toEqual({
      leader: "passed",
      trailer: "not passed",
      crash: "broken",
    })
    expect(line.check.fakesPassed).toEqual([])
    const { numbers, ...open } = line
    expect(JSON.stringify(open)).not.toMatch(/stats|growth|pnl|net/)
    const opened = openNumbers(numbers as Sealed, privateKey)
    expect(opened).toHaveProperty(["candidate: leader", "growth", "percent"])
    expect(JSON.stringify(numbers)).not.toContain("leader")
  })

  it("says what it could see from open days alone", () => {
    // 48 trades a day on open days, for 22 days.
    expect(readingIn(first).results[0]?.sees).toBeCloseTo(
      88 / Math.sqrt(48 * 22)
    )
  })

  it("does not read a family twice on a day, neither in one batch nor later", async () => {
    expect(first).toContainEqual(
      expect.objectContaining({ kind: "refused", id: "later" })
    )
    const setup = {
      ...base,
      lines: [
        ...base.lines,
        freeze("copy", { key: "leader" }),
        readingIn(first),
      ],
      programs: { ...base.programs, copy: base.programs.trailer! },
    }
    for (const id of ["leader", "later", "copy"]) {
      const again = await readFirst(setup, [id], daysFrom(10, 22), 6)
      expect(again).toEqual([expect.objectContaining({ kind: "refused", id })])
    }
  })

  it("reads nothing without a key, without enough days, or before a day is over", async () => {
    await expect(
      readFirst({ ...base, numbersKey: null }, ["leader"], days, 5)
    ).rejects.toThrow("no key")
    await expect(
      readFirst({ ...base, wrap: [] }, ["leader"], days, 5)
    ).rejects.toThrow("not shut off")
    await expect(
      readFirst(base, ["leader"], daysFrom(20, 22), 5)
    ).rejects.toThrow("has ended")
    expect(await readFirst(base, ["leader"], daysFrom(2, 19), 5)).toEqual([
      expect.objectContaining({ kind: "refused" }),
    ])
    expect(await readFirst(base, ["leader"], daysFrom(0, 22), 5)).toEqual([
      expect.objectContaining({ kind: "refused" }),
    ])
  })

  it("admits nobody through an open door", () => {
    const standing = (openUntil: number | null) =>
      bookOf([freeze("leader", { openUntil }), ...first], BOOK).candidates.get(
        "leader"
      )
    expect(standing(FIRST)).toMatchObject({ state: "passed", place: 1 })
    expect(standing(null)).toMatchObject({
      state: "passed",
      place: null,
      isForward: false,
    })
  })
})

describe("the witness", () => {
  it("says the same words from the ledger as it stood, and a changed program is disputed", async () => {
    const reading = readingIn(first)
    const lines = [...base.lines, ...first, freeze("late", { key: "leader" })]
    const setup = { ...base, lines, now: base.now + 1 }
    const said = await witness(setup, reading.at, 99)
    expect(said.words).toEqual(
      reading.results.map(({ id, word }) => ({ id, word }))
    )
    const standing = (one: typeof said) =>
      bookOf([...lines, one], BOOK).candidates.get("leader")
    expect(standing(said)?.isDisputed).toBe(false)
    const other = said.words.map(({ id }) => ({ id, word: "broken" as const }))
    expect(standing({ ...said, words: other })).toMatchObject({
      isDisputed: true,
      isForward: true,
    })
    await expect(witness(setup, 1, 99)).rejects.toThrow("No reading")
  })
})

describe("the forward judge", () => {
  it("counts the days after the admission alone, and asks for every one", async () => {
    const reading: ReadingLine = {
      ...readingIn(first),
      at: FIRST + 26 * DAY,
      check: {
        at: FIRST + 26 * DAY,
        statedRate: 0.001,
        fakes: 20,
        fakesPassed: [],
        fakesBroken: [],
        plantsFound: ["a"],
        plantsMissed: [],
      },
    }
    const lines = [...base.lines, reading]
    const setup = {
      ...base,
      lines,
      now: FIRST + 47 * DAY,
      numbersKey: null,
      isReplay: true,
    }
    const line = await readForward(setup, FIRST + 44 * DAY)
    expect(line?.earned).toEqual(["leader"])
    expect(line?.numbers).toMatchObject([{ from: FIRST + 26 * DAY }])
    expect(
      bookOf([...lines, line!], BOOK).candidates.get("leader")?.state
    ).toBe("proven")
    // Nobody but the admitted one is asked.
    expect(line?.numbers).toHaveLength(1)
    await expect(
      readForward({ ...setup, now: FIRST + 60 * DAY }, FIRST + 50 * DAY)
    ).rejects.toThrow("no saved markets")
  })
})

describe("the seals", () => {
  it("open nothing of Bitcoin's sealed weeks, without a list and whatever the dataset holds", async () => {
    let opened = 0
    const history = {
      ...base.history,
      day: (...asked: Parameters<typeof base.history.day>) => {
        opened++
        return base.history.day(...asked)
      },
    }
    for (const hasRun of [[], ["january"]])
      await expect(
        readMarkets(
          { ...base, history, hasRun },
          ["KXBTC15M"],
          [Date.UTC(2026, 11, 6)]
        )
      ).rejects.toThrow("sealed")
    await expect(
      readMarkets(
        {
          ...base,
          history,
          seals: [
            {
              series: ["GOOD"],
              from: FIRST + 5 * DAY,
              countsFrom: null,
              test: "x",
            },
          ],
        },
        ["GOOD"],
        daysFrom(3, 4)
      )
    ).rejects.toThrow("sealed")
    expect(opened).toBe(0)
  })
})
