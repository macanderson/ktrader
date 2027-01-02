import { generateKeyPairSync } from "node:crypto"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { MarketBars } from "@ktrader/core/backtest"
import { bookOf, readingProblem } from "@ktrader/core/factory/book"
import type {
  FreezeLine,
  JudgeLine,
  ReadingLine,
  StartedLine,
} from "@ktrader/core/factory/book"
import {
  AGREEMENT,
  FIRST_READING_ADMITS,
  PROGRAM_BATCH,
  PROGRAM_JUDGE_FORM,
} from "@ktrader/core/factory/settings"
import { fairMarkets } from "@ktrader/core/sim/testing"
import { memoryStore } from "@ktrader/db"
import { publishDataset, saveShard } from "@ktrader/db/documents"
import { beforeAll, describe, expect, it, vi } from "vitest"

import { backtestHistory } from "../jobs/backtest-history"
import { practice, readFirst, readForward } from "./judge"
import { readMarkets, valuesIn } from "./judge-days"
import type { JudgeSetup, Start } from "./judge-days"
import { openNumbers } from "./numbers-seal"
import type { Sealed } from "./numbers-seal"
import { witness } from "./witness"

const DAY = 86_400_000
const HOUR = 3_600_000
const FIRST = Date.UTC(2026, 0, 1)
const DAYS = 46
const ADMITTED = FIRST + 26 * DAY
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
  /** A number, or what works one out for each look. */
  minute: number | string,
  side: "leads" | "trails",
  /** It ends after as many answers. */
  answers = Infinity
): Start => {
  const path = join(folder, `${name}.mjs`)
  writeFileSync(
    path,
    `import { createInterface } from "node:readline"
const quotes = new Map()
let left = ${answers.toString()}
for await (const line of createInterface({ input: process.stdin })) {
  const { see, decide } = JSON.parse(line)
  if (see) for (const one of see.bars) quotes.set(one.ticker, one)
  if (!decide) continue
  if (left-- <= 0) process.exit(1)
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
const quitsAfter = (name: string, answers: number): Start =>
  program(name, 6, "leads", answers)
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

/** What the runner writes before a day is opened. */
const started = (
  at: number,
  ids: readonly string[],
  days: readonly number[],
  changes: Partial<StartedLine> = {}
): StartedLine => ({
  kind: "started",
  at,
  form: PROGRAM_JUDGE_FORM,
  judge: "2".repeat(40),
  ids,
  days,
  seed: 5,
  isReplay: false,
  ...changes,
})
/** Starts a batch and reads it. */
const readNow = (
  setup: JudgeSetup,
  ids: readonly string[],
  days: readonly number[],
  changes: Partial<StartedLine> = {}
) => {
  const at = setup.now - 1
  const lines = [...setup.lines, started(at, ids, days, changes)]
  return readFirst({ ...setup, lines }, at)
}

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
// A batch is some 25 runs of a program in a process of its own.
vi.setConfig({ testTimeout: 180_000 })
beforeAll(async () => {
  const store = memoryStore()
  // In `turned` the leader loses from the admission on, as it does when its first days were saved wrong.
  const turned = markets.map((one) => {
    const trails = (one.bid[6] ?? 0) >= 5_000 ? "no" : "yes"
    return one.openTs < ADMITTED ? one : ({ ...one, result: trails } as const)
  })
  // In `late` one contract opens on a day and settles on the next.
  const late = markets.map((one, n) =>
    n === 30 * 48 + 47
      ? { ...one, stepMs: HOUR, closeTs: one.openTs + 15 * HOUR }
      : one
  )
  for (const [id, all] of Object.entries({ good: markets, turned, late })) {
    const shards = []
    for (let day = 0; day < DAYS; day++)
      shards.push(
        await saveShard(store, id, all.slice(day * 48, (day + 1) * 48))
      )
    await publishDataset(
      store,
      {
        id,
        title: "Made up",
        kind: "updown",
        stepMs: 60_000,
        lockedFrom: FIRST + 365 * DAY,
        source: "Made up.",
      },
      shards
    )
  }
  base = {
    history: backtestHistory(store, "agent"),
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
    secondsPerDay: 5,
    numbersKey: publicKey,
    heldFrom: FIRST,
    admits: true,
    share: 0.8,
    now: FIRST + 40 * DAY,
    judge: "2".repeat(40),
  }
  const line = started(
    base.now - 1,
    ["leader", "trailer", "crash", "later"],
    days
  )
  first = [
    line,
    ...(await readFirst({ ...base, lines: [...base.lines, line] }, line.at)),
  ]
  // Programs in Python start here. On a busy machine in CI that took more than a minute.
}, 300_000)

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
      expect.objectContaining({ kind: "refused", id: "later", hasRead: true })
    )
    const setup = {
      ...base,
      lines: [...base.lines, freeze("copy", { key: "leader" }), ...first],
      now: base.now + 1,
      programs: { ...base.programs, copy: base.programs.trailer! },
    }
    for (const id of ["leader", "later", "copy"]) {
      const again = await readNow(setup, [id], daysFrom(10, 22))
      expect(again).toEqual([expect.objectContaining({ kind: "refused", id })])
    }
  })

  it("reads nothing without a key, without enough days, or before a day is over", async () => {
    await expect(
      readNow({ ...base, numbersKey: null }, ["leader"], days)
    ).rejects.toThrow("no key")
    await expect(
      readNow({ ...base, wrap: [] }, ["leader"], days)
    ).rejects.toThrow("not shut off")
    await expect(readNow(base, ["leader"], daysFrom(20, 22))).rejects.toThrow(
      "has ended"
    )
    expect(await readNow(base, ["leader"], daysFrom(2, 19))).toEqual([
      expect.objectContaining({ kind: "refused" }),
    ])
    expect(await readNow(base, ["leader"], daysFrom(0, 22))).toEqual([
      expect.objectContaining({ kind: "refused" }),
    ])
  })

  it("waits until the contracts of the last day have settled, when they live for days", async () => {
    const store = memoryStore()
    const long = markets
      .slice(0, 24 * 48)
      .filter((_, n) => n % 48 === 0)
      .map((one) => ({ ...one, stepMs: 6 * 3_600_000 }))
      .map((one) => ({
        ...one,
        closeTs: one.openTs + one.bid.length * one.stepMs,
      }))
    const shards = []
    for (const one of long) shards.push(await saveShard(store, "long", [one]))
    const info = { id: "long", title: "Made up", kind: "updown" } as const
    await publishDataset(
      store,
      {
        ...{ ...info, stepMs: 6 * 3_600_000, source: "Made up." },
        lockedFrom: FIRST + 365 * DAY,
      },
      shards
    )
    const setup = {
      ...{ ...base, datasets: { GOOD: "long" } },
      history: backtestHistory(store, "agent"),
    }
    const why = async (now: number): Promise<string> => {
      const [line] = await readNow({ ...setup, now }, ["leader"], days)
      return line?.kind === "refused" && !line.hasRead ? line.why : ""
    }
    // The contract of the last day, 23, settles on day 26 at 18:00, and its result is waited for.
    expect(await why(FIRST + 26.7 * DAY)).toContain("may still be open")
    expect(await why(FIRST + 27 * DAY)).toContain("too few results")
  })

  it("is broken before it began when nobody has recorded its variable", async () => {
    const lines = [...base.lines, freeze("rows", { variables: ["pace_v1"] })]
    const values = [{ ts: FIRST, ticker: "GOOD-0", values: { pace_v1: null } }]
    const read = await readNow({ ...base, lines, values }, ["rows"], days)
    expect(read).toEqual([
      expect.objectContaining({
        kind: "refused",
        why: "Broken before it began: nobody has recorded the variable pace_v1.",
        hasRead: false,
      }),
    ])
  })

  it("holds who broke to the days that it saw, and who acts by chance is broken", async () => {
    const setup = {
      ...base,
      now: base.now + 2,
      lines: [
        ...base.lines,
        freeze("quits"),
        freeze("again"),
        freeze("dice"),
        started(base.now, ["quits"], days),
      ],
      programs: {
        ...base.programs,
        quits: quitsAfter("quits", 300),
        again: base.programs.leader!,
        dice: program("dice", "Math.floor(Math.random() * 9)", "leads"),
      },
    }
    expect(await readNow(setup, ["again"], days)).toContainEqual(
      expect.objectContaining({
        kind: "refused",
        id: "again",
        why: "It may not read these days.",
        hasRead: true,
      })
    )
    const alone = { ...setup, lines: setup.lines.slice(0, -1) }
    expect(readingIn(await readNow(alone, ["dice"], days)).results).toEqual([
      expect.objectContaining({ id: "dice", word: "broken" }),
    ])
  })

  it("blames no candidate for a machine that runs nothing, and replays no held-back day", async () => {
    await expect(
      readNow({ ...base, wrap: ["false"] }, ["leader"], days)
    ).rejects.toThrow("This machine")
    expect(await readNow(base, ["leader"], days, { isReplay: true })).toEqual([
      expect.objectContaining({ hasRead: false, id: "leader" }),
    ])
    await expect(
      readNow(base, ["leader"], days, { form: "p0" })
    ).rejects.toThrow("another judge")
    await expect(practice(base, freeze("leader"), days)).rejects.toThrow(
      "held back"
    )
    await expect(readFirst(base, 1)).rejects.toThrow("has started")
    const lines = [...base.lines, ...first]
    await expect(readFirst({ ...base, lines }, base.now - 1)).rejects.toThrow(
      "words already"
    )
  })

  it("says nothing when the machine dies on the way", async () => {
    // Starts programs until `left` starts are used up.
    const count = join(folder, "starts")
    const dying = (left: number): string[] => {
      writeFileSync(count, left.toString())
      const path = join(folder, "dying.sh")
      writeFileSync(
        path,
        `n=$(cat ${count}); echo $((n - 1)) > ${count}; [ "$n" -gt 0 ] && exec "$@"`
      )
      return ["sh", path]
    }
    for (const left of [1, 5])
      await expect(
        readNow({ ...base, wrap: dying(left) }, ["leader"], days)
      ).rejects.toThrow("This machine")
  })

  it("holds no single failed start against a program", async () => {
    const path = join(folder, "once.sh")
    const count = join(folder, "once")
    // The start number `at` fails, and all others go on.
    const failing = (at: number): string[] => {
      writeFileSync(count, "0")
      writeFileSync(
        path,
        `n=$(($(cat ${count}) + 1)); echo $n > ${count}; [ "$n" -ne ${at.toString()} ] && exec "$@"`
      )
      return ["sh", path]
    }
    await readNow({ ...base, wrap: failing(-1) }, ["leader"], days)
    const starts = Number(readFileSync(count, "utf8"))
    // The last start checks the machine, and the one before it asks whether the candidate does the same twice.
    await expect(
      readNow({ ...base, wrap: failing(starts - 1) }, ["leader"], days)
    ).rejects.toThrow("same start")
  })

  it("asks an earlier start only up to the last day that is shared", async () => {
    // Its later days are not saved.
    const open = started(base.now, ["leader"], daysFrom(20, 40))
    const setup = {
      ...base,
      now: FIRST + 70 * DAY,
      lines: [...base.lines, open],
    }
    expect(
      readingIn(await readNow(setup, ["trailer"], days)).results[0]?.word
    ).toBe("not passed")
  })

  it("finds the family of one that idles until the other's days begin", async () => {
    // Started on the shared days alone it would do nothing at all.
    const setup = {
      ...base,
      now: base.now + 2,
      lines: [
        ...base.lines,
        freeze("idler"),
        started(base.now, ["leader"], daysFrom(14, 22)),
      ],
      programs: {
        ...base.programs,
        idler: program(
          "idler",
          `((globalThis.first ??= decide.ts) < ${(FIRST + 3 * DAY).toString()} && decide.ts >= ${(FIRST + 14 * DAY).toString()} ? 6 : -1)`,
          "leads"
        ),
      },
    }
    expect(await readNow(setup, ["idler"], days)).toContainEqual(
      expect.objectContaining({ kind: "refused", id: "idler", hasRead: true })
    )
  })

  it("burns no day that is sealed or too thin", async () => {
    const seals = [
      { series: ["GOOD"], from: FIRST, countsFrom: null, test: "x" },
    ]
    expect(await readNow({ ...base, seals }, ["leader"], days)).toEqual([
      expect.objectContaining({
        hasRead: false,
        why: expect.stringContaining("sealed") as string,
      }),
    ])
  })

  it("admits to paper as the judge is set, and no further", () => {
    expect(FIRST_READING_ADMITS).toBe(true)
    expect(
      bookOf([...base.lines, ...first], BOOK).candidates.get("leader")
    ).toMatchObject({ state: "passed", place: 1, admittedTo: "paper" })
  })

  it("admits nobody while it is switched off, and a later judge lets none of them in", async () => {
    const line = started(base.now - 1, ["leader"], days)
    const read = await readFirst(
      { ...base, lines: [...base.lines, line], admits: false },
      line.at
    )
    const { candidates } = bookOf([...base.lines, line, ...read], BOOK)
    expect(candidates.get("leader")).toMatchObject({
      state: "passed",
      place: null,
      isForward: false,
    })
  })

  it("runs nobody after an alarm of the canary, and then no more at all", async () => {
    const line = started(base.now - 1, ["leader"], days)
    const lines = [...base.lines, line]
    const { canaryBar } = PROGRAM_BATCH
    Object.assign(PROGRAM_BATCH, { canaryBar: -Infinity })
    const read = await readFirst({ ...base, lines }, line.at).finally(() =>
      Object.assign(PROGRAM_BATCH, { canaryBar })
    )
    expect(read).toEqual([
      expect.objectContaining({
        kind: "refused",
        id: "leader",
        hasRead: false,
      }),
      expect.objectContaining({ kind: "reading", results: [] }),
    ])
    const all = [...lines, ...read]
    expect(bookOf(all, BOOK).firstReading).toBe("off")
    expect(readingProblem(all, "leader", days, BOOK)).toContain("is off")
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
    const said = await witness(setup, reading.at)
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
    await expect(witness(setup, 1)).rejects.toThrow("No reading")
    // It runs the same unknown programs.
    await expect(
      witness({ ...setup, wrap: undefined }, reading.at)
    ).rejects.toThrow("not shut off")
  })
})

/** The ledger after a first reading at ADMITTED that let `leader` in. */
const admitted = (): JudgeLine[] => {
  const reading: ReadingLine = {
    ...readingIn(first),
    at: ADMITTED,
    check: {
      at: ADMITTED,
      statedRate: 0.001,
      fakes: 20,
      fakesPassed: [],
      fakesBroken: [],
      plantsFound: ["a"],
      plantsMissed: [],
      canary: "quiet",
    },
  }
  return [...base.lines, first[0]!, reading]
}

describe("the forward judge", () => {
  it("counts the days after the admission alone, and asks for every one", async () => {
    const lines = admitted()
    const setup = {
      ...base,
      lines,
      now: FIRST + 47 * DAY,
    }
    const line = await readForward(setup, FIRST + 44 * DAY)
    expect(line?.earned).toEqual(["leader"])
    const numbers = openNumbers(line?.numbers as Sealed, privateKey)
    // Nobody but the admitted one is asked.
    expect(numbers).toHaveLength(1)
    expect(numbers).toMatchObject([{ from: ADMITTED }])
    expect(
      bookOf([...lines, line!], BOOK).candidates.get("leader")?.state
    ).toBe("proven")
    // Whose days are not all there is named, and stands in nobody's way.
    const later = await readForward(
      { ...setup, now: FIRST + 60 * DAY },
      FIRST + 50 * DAY
    )
    expect(later).toMatchObject({ earned: [], stopped: [] })
    expect(later?.missing.map(({ id }) => id)).toEqual(["leader"])
    expect(later?.missing[0]?.why).toContain("no saved markets")
  })
})

describe("the live days", () => {
  const forwardOn = async (
    dataset: string,
    { lookAfter = 14, again = dataset, lines = admitted() } = {}
  ) => {
    const setup = {
      ...{ ...base, lines, datasets: { GOOD: dataset } },
      now: FIRST + 47 * DAY,
    }
    const { days: found } = AGREEMENT
    Object.assign(AGREEMENT, { days: lookAfter })
    try {
      const line = await readForward(setup, FIRST + 44 * DAY)
      const more = { datasets: { GOOD: again }, lines: [...lines, line!] }
      const other = { ...setup, ...more, now: setup.now + 1 }
      const said = await witness(other, line!.at)
      const { candidates } = bookOf([...lines, line!, said], BOOK)
      return { line, leader: candidates.get("leader") }
    } finally {
      Object.assign(AGREEMENT, { days: found })
    }
  }
  const leads = [{ id: "leader", admittedAt: ADMITTED }]

  it("say that the edge is there, and let nobody in to real money out of saved days", async () => {
    const { line, leader } = await forwardOn("good")
    expect(line).toMatchObject({ live: "saved", agreed: leads, doubted: [] })
    expect(leader).toMatchObject({ admittedTo: "paper", isDisputed: false })
  })

  it("put it in doubt when the edge is not there", async () => {
    const { line, leader } = await forwardOn("turned")
    expect(line).toMatchObject({ agreed: [], doubted: leads })
    expect(leader).toMatchObject({
      ...{ state: "in doubt", admittedTo: null, isDisputed: false },
    })
  })

  it("are disputed when the witness finds something else in them", async () => {
    const { leader } = await forwardOn("good", { again: "turned" })
    expect(leader?.isDisputed).toBe(true)
  })

  it("are not all there while a contract that opened on them is open", async () => {
    // The 19 days end with the last one that is asked for.
    const { line } = await forwardOn("good", { lookAfter: 19 })
    expect(line?.agreed).toEqual(leads)
    const late = await forwardOn("late", { lookAfter: 19 })
    expect(late.line).toMatchObject({ agreed: [], doubted: [], missing: [] })
  })

  it("are more for a reading of more days", async () => {
    const lines = admitted().map((line) =>
      line.kind === "started" ? { ...line, days: daysFrom(-34, 56) } : line
    )
    const { line } = await forwardOn("good", { lines })
    expect(line).toMatchObject({ agreed: [], doubted: [], missing: [] })
  })
})

describe("the seals", () => {
  it("drop the rows of sealed markets before anybody looks at them", () => {
    const row = (ticker: string, ts: number) =>
      JSON.stringify({ ticker, ts, values: { pace_v1: 1 } })
    const text = [
      row("KXBTC15M-A", Date.UTC(2026, 11, 5)),
      row("KXBTC15M-B", Date.UTC(2026, 11, 20)),
      row("KXBTC15M-C", Date.UTC(2026, 11, 6)),
      row("GOOD-1", Date.UTC(2026, 11, 20)),
    ].join("\n")
    expect(valuesIn(text, base).map(({ ticker }) => ticker)).toEqual([
      "KXBTC15M-A",
      "GOOD-1",
    ])
  })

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
