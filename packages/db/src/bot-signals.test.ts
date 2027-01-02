import {
  DEFAULT_LIMITS,
  MOST_QTY,
  SIGNAL_GENESIS,
  type SignalEntry,
  type SignalHead,
  type SignalLine,
} from "@ktrader/core"
import { beforeEach, describe, expect, it } from "vitest"

import { type DocumentStore, memoryStore } from "./blob"
import {
  appendSignals,
  chainSignal,
  checkSignalLog,
  checkSignals,
  isSignalLine,
  type LogTail,
  NO_SIGNALS,
  readSignalLines,
  readSignals,
  SEGMENT,
  SignalConflict,
} from "./bot-signals"
import { NOW } from "./testing/samples"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const other: Viewer = {
  userId: "other",
  role: "member",
  accountId: "other",
}

let store: DocumentStore
beforeEach(() => {
  store = memoryStore()
})

const signal = (n: number): SignalLine => ({
  kind: "signal",
  ts: NOW + n * 1_000,
  runId: "run-1",
  ticker: `TEST-${n}`,
  closeTs: NOW + n * 1_000 + 300_000,
  side: n % 2 === 0 ? "yes" : "no",
  reason: "The odds are better than the price.",
  quote: { ts: NOW, bid: 4_000, bidQty: 500, ask: 4_300, askQty: 700 },
  book: {
    ts: NOW,
    bids: [
      [4_000, 500],
      [3_900, 1_000],
    ],
    asks: [[4_300, 700]],
  },
  model: 0.5,
  blended: 0.48,
  index: 50_010.5,
  order: {
    clientId: `run-1-TEST-${n}-1`,
    book: "bid",
    price: 4_300,
    qty: 100,
    expiresTs: NOW + 10_000,
  },
  refused: null,
})

const others: SignalLine[] = [
  {
    kind: "run",
    ts: NOW,
    runId: "run-1",
    mode: "paper",
    rule: { checksum: "r1-0f3a9c2d41b7e85c6a1d9e04b3f7", counted: true },
    limits: DEFAULT_LIMITS,
  },
  {
    kind: "fill",
    ts: NOW,
    signal: 2,
    clientId: "run-1-TEST-2-1",
    price: 4_300,
    qty: 100,
    fee: 17_200,
    maker: false,
    fillTs: NOW - 5,
  },
  {
    kind: "order",
    ts: NOW,
    signal: 2,
    clientId: "run-1-TEST-2-1",
    status: "filled",
    filledQty: 100,
    error: null,
  },
  {
    kind: "quote",
    ts: NOW,
    signal: 2,
    ticker: "TEST-2",
    afterMs: 180_000,
    quote: null,
    why: "The market had closed.",
  },
  {
    kind: "stop",
    ts: NOW,
    runId: "run-1",
    reason: "drawdown",
    note: "The run fell too far from its best point.",
  },
  {
    kind: "limits",
    ts: NOW,
    runId: "run-1",
    limits: { ...DEFAULT_LIMITS, maxOpenOrders: 2 },
  },
]

/** A chain of every kind of line, then signals up to `count` lines. */
function chain(count: number): SignalEntry[] {
  const entries: SignalEntry[] = []
  let head: SignalHead = NO_SIGNALS
  for (let n = 1; n <= count; n++) {
    const entry = chainSignal(head, others[n - 1] ?? signal(n))
    entries.push(entry)
    head = { seq: entry.seq, hash: entry.hash }
  }
  return entries
}

const headOf = (entries: SignalEntry[]): SignalHead => {
  const last = entries.at(-1)
  return last ? { seq: last.seq, hash: last.hash } : NO_SIGNALS
}

describe("the chain of the signal log", () => {
  it("starts at 64 zeros and numbers the lines from 1", () => {
    const [first, second] = chain(2)
    expect(NO_SIGNALS).toEqual({ seq: 0, hash: SIGNAL_GENESIS })
    expect(first).toMatchObject({ seq: 1, prev: "0".repeat(64) })
    expect(first?.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(second).toMatchObject({ seq: 2, prev: first?.hash })
  })

  it("adds up for a log that was left alone", () => {
    const entries = chain(12)
    expect(checkSignals(entries, headOf(entries))).toEqual({
      ok: true,
      count: 12,
      head: headOf(entries),
      at: null,
      problem: null,
    })
    expect(checkSignals([])).toMatchObject({ ok: true, head: NO_SIGNALS })
    expect(checkSignals([], NO_SIGNALS).ok).toBe(true)
  })

  it("finds a changed line, whatever was changed in it", () => {
    const entries = chain(12)
    const paths = (value: unknown, path: string[] = []): string[][] =>
      typeof value === "object" && value !== null
        ? Object.entries(value).flatMap(([key, item]) =>
            paths(item, [...path, key])
          )
        : [path]
    let tried = 0
    for (const [index, entry] of entries.entries())
      for (const path of paths(entry)) {
        const copy = structuredClone(entries) as unknown as Record<
          string,
          unknown
        >[]
        let at = copy[index] ?? {}
        for (const key of path.slice(0, -1)) at = at[key] as typeof at
        const last = path.at(-1) ?? ""
        const was = at[last]
        // A little more, another word, or the other answer.
        at[last] =
          typeof was === "number"
            ? was + 1
            : typeof was === "string"
              ? was.replace(/.$/, (end) => (end === "0" ? "1" : "0"))
              : typeof was === "boolean"
                ? !was
                : 0
        const check = checkSignals(copy, headOf(entries))
        expect([path.join("."), check.ok, check.at]).toEqual([
          path.join("."),
          false,
          // A changed number makes the line look like another one. Anything else is found on the line itself.
          entry.seq,
        ])
        tried++
      }
    expect(tried).toBeGreaterThan(150)
  })

  it("finds a changed line even when its own hash was made to fit", () => {
    const entries = chain(6)
    const second = entries[1]
    if (!second || second.line.kind !== "fill") throw new Error("no fill")
    // The fill is made a cent cheaper, and the line hashed again as the bot would.
    const forged = chainSignal(
      { seq: 1, hash: second.prev },
      { ...second.line, price: second.line.price - 100 }
    )
    const changed = entries.map((entry) => (entry.seq === 2 ? forged : entry))
    expect(checkSignals(changed)).toMatchObject({
      ok: false,
      at: 3,
      problem:
        "Line 3 does not follow the line before it: that line was changed, removed or moved.",
    })
  })

  it("finds a removed line", () => {
    const entries = chain(8)
    for (const gone of [1, 4, 7]) {
      const rest = entries.filter(({ seq }) => seq !== gone)
      expect(checkSignals(rest, headOf(entries))).toMatchObject({
        ok: false,
        at: gone,
        problem: `Line ${gone} is missing: line ${gone + 1} comes in its place.`,
      })
    }
  })

  it("finds lines cut off the end, as long as the bot's count is at hand", () => {
    const entries = chain(8)
    const cut = entries.slice(0, 6)
    expect(checkSignals(cut, headOf(entries))).toMatchObject({
      ok: false,
      at: null,
      problem:
        "The log ends at line 6, but the bot has written 8: lines are missing at the end.",
    })
    // Without the count the rest is a sound chain, which is why the count is kept elsewhere.
    expect(checkSignals(cut).ok).toBe(true)
    expect(checkSignals([], headOf(entries)).ok).toBe(false)
  })

  it("finds two lines that changed places", () => {
    const entries = chain(8)
    const swapped = entries.map((entry, n) =>
      n === 3 ? entries[4] : n === 4 ? entries[3] : entry
    )
    expect(checkSignals(swapped, headOf(entries))).toMatchObject({
      ok: false,
      at: 4,
    })
    const moved = [...entries.slice(1), entries[0]]
    expect(checkSignals(moved, headOf(entries))).toMatchObject({
      ok: false,
      at: 1,
    })
  })

  it("finds a line that was put in, a line twice and a line that is none", () => {
    const entries = chain(8)
    const extra = chainSignal(headOf(entries.slice(0, 3)), signal(99))
    const withExtra = [...entries.slice(0, 3), extra, ...entries.slice(3)]
    expect(checkSignals(withExtra)).toMatchObject({ ok: false, at: 5 })
    const twice = [...entries.slice(0, 3), ...entries.slice(2)]
    expect(checkSignals(twice)).toMatchObject({ ok: false, at: 4 })
    for (const broken of [null, {}, "line", { ...entries[2], line: {} }]) {
      const damaged = entries.map((entry, n) => (n === 2 ? broken : entry))
      expect(checkSignals(damaged)).toMatchObject({
        ok: false,
        at: 3,
        problem: "Line 3 is damaged: it is not a signal line.",
      })
    }
  })

  it("keeps the strategies of a run and the strategy of each signal, and finds a damaged one", () => {
    const run: SignalLine = {
      kind: "run",
      ts: NOW,
      runId: "run-1",
      mode: "paper",
      rule: { checksum: "r1-0f3a9c2d41b7e85c6a1d9e04b3f7", counted: false },
      limits: DEFAULT_LIMITS,
      legs: [
        {
          id: "btc",
          checksum: "r1-0f3a9c2d41b7e85c6a1d9e04b3f7",
          markets: [{ series: "TEST15", share: 0.5 }],
        },
        {
          id: "eth",
          checksum: "r1-1f3a9c2d41b7e85c6a1d9e04b3f7",
          markets: [{ series: "OTHER15", share: 0.25, grows: true }],
        },
      ],
    }
    const signalled = signal(2)
    if (signalled.kind !== "signal") throw new Error("This is no signal.")
    const bought: SignalLine = { ...signalled, leg: "eth" }
    const first = chainSignal(NO_SIGNALS, run)
    const second = chainSignal({ seq: first.seq, hash: first.hash }, bought)
    expect(checkSignals([first, second])).toMatchObject({ ok: true, count: 2 })
    expect(JSON.parse(JSON.stringify([first, second]))).toEqual([first, second])
    // The hash covers the strategies: another share is another line.
    const other = {
      ...first,
      line: { ...run, legs: run.legs?.map((leg) => ({ ...leg, markets: [] })) },
    }
    expect(checkSignals([other, second])).toMatchObject({ ok: false, at: 1 })
    for (const line of [
      { ...run, legs: "btc" },
      { ...run, legs: [{ id: "Not a name", checksum: "abc", markets: [] }] },
      { ...run, legs: [{ id: "btc" }] },
      {
        ...run,
        legs: run.legs?.map((leg) => ({
          ...leg,
          markets: [{ series: "TEST15", share: 1, grows: false }],
        })),
      },
    ])
      expect(checkSignals([{ ...first, line }, second])).toMatchObject({
        ok: false,
        at: 1,
        problem: "Line 1 is damaged: it is not a signal line.",
      })
    expect(
      checkSignals([
        first,
        { ...second, line: { ...bought, leg: "Not a name" } },
      ])
    ).toMatchObject({
      ok: false,
      at: 2,
      problem: "Line 2 is damaged: it is not a signal line.",
    })
  })

  it("takes lines from before and after the bot measured how late the index was, and finds a changed measure", () => {
    const old = signal(1)
    const late = { ...signal(2), indexDelayMs: -140, minuteAgeMs: 59_000 }
    const first = chainSignal(NO_SIGNALS, old)
    const second = chainSignal(first, late)
    const entries = [first, second]
    expect(checkSignals(entries, headOf(entries)).ok).toBe(true)
    const faster = { ...second, line: { ...late, indexDelayMs: 0 } }
    expect(checkSignals([first, faster], headOf(entries))).toMatchObject({
      ok: false,
      at: 2,
    })
    expect(isSignalLine(late)).toBe(true)
    expect(isSignalLine({ ...late, indexDelayMs: "late" })).toBe(false)
    expect(isSignalLine({ ...late, minuteAgeMs: 0.5 })).toBe(false)
  })

  it("takes lines with and without the night behind the odds, and finds a changed one", () => {
    const nightTs = Date.UTC(2026, 11, 28)
    const usual = signal(1)
    const nightly = { ...signal(2), nightTs }
    const first = chainSignal(NO_SIGNALS, usual)
    const second = chainSignal(first, nightly)
    const entries = [first, second]
    expect(checkSignals(entries, headOf(entries)).ok).toBe(true)
    const other = { ...nightly, nightTs: nightTs - 86_400_000 }
    expect(
      checkSignals([first, { ...second, line: other }], headOf(entries))
    ).toMatchObject({ ok: false, at: 2 })
    expect(isSignalLine({ ...nightly, nightTs: "last night" })).toBe(false)
    expect(isSignalLine({ ...nightly, nightTs: null })).toBe(false)
  })

  it("takes lines with and without how far the trust had learned, and finds a changed one", () => {
    const through = Date.UTC(2026, 11, 28, 14, 45)
    const old = signal(1)
    const learned = { ...signal(2), through }
    const first = chainSignal(NO_SIGNALS, old)
    const second = chainSignal(first, learned)
    const entries = [first, second]
    expect(checkSignals(entries, headOf(entries)).ok).toBe(true)
    const later = { ...learned, through: through + 900_000 }
    expect(
      checkSignals([first, { ...second, line: later }], headOf(entries))
    ).toMatchObject({ ok: false, at: 2 })
    expect(isSignalLine({ ...learned, through: "today" })).toBe(false)
    expect(isSignalLine({ ...learned, through: null })).toBe(false)
  })

  it("takes the end of an order with and without its times, and finds a changed one", () => {
    const old = {
      kind: "order",
      ts: 5_000,
      signal: 1,
      clientId: "r-1",
      status: "filled",
      filledQty: 100,
      error: null,
    } as const
    const times = { indexTs: 1, indexHeardTs: 2, sentTs: 3, answeredTs: 4 }
    const first = chainSignal(NO_SIGNALS, old)
    const second = chainSignal(headOf([first]), { ...old, times })
    expect(checkSignals([first, second], headOf([second]))).toMatchObject({
      ok: true,
      count: 2,
    })
    const faster = { ...old, times: { ...times, sentTs: 2 } }
    expect(
      checkSignals([first, { ...second, line: faster }], headOf([second]))
    ).toMatchObject({ ok: false, at: 2 })
    expect(isSignalLine({ ...old, times: { sentTs: 3 } })).toBe(true)
    // As a version that knows more would write it.
    expect(isSignalLine({ ...old, times: { ...times, more: 1 } })).toBe(true)
    expect(isSignalLine({ ...old, times: {} })).toBe(false)
    expect(isSignalLine({ ...old, times: { sentTs: "now" } })).toBe(false)
  })

  it("finds a log that was written anew from some line on", () => {
    const entries = chain(8)
    // Everything from line 5 on is replaced by a chain that adds up.
    let head = headOf(entries.slice(0, 4))
    const rewritten = entries.slice(0, 4)
    for (let n = 5; n <= 8; n++) {
      const entry = chainSignal(head, signal(n + 100))
      rewritten.push(entry)
      head = { seq: entry.seq, hash: entry.hash }
    }
    expect(checkSignals(rewritten).ok).toBe(true)
    expect(checkSignals(rewritten, headOf(entries))).toMatchObject({
      ok: false,
      at: 8,
      problem:
        "Line 8 is not the one the bot wrote last: the log was rewritten.",
    })
    // Longer than the bot's count, and different at that count.
    const longer = [...rewritten, chainSignal(head, signal(200))]
    expect(checkSignals(longer, headOf(entries)).ok).toBe(false)
    // The bot's count may lag behind the log, never differ from it.
    expect(checkSignals(entries, headOf(entries.slice(0, 5))).ok).toBe(true)
  })

  it("finds a signal that is dated after its window closed", () => {
    const late = signal(1)
    if (late.kind !== "signal") throw new Error("no signal")
    for (const ts of [late.closeTs, late.closeTs + 1]) {
      const entry = chainSignal(NO_SIGNALS, { ...late, ts })
      expect(checkSignals([entry])).toMatchObject({
        ok: false,
        at: 1,
        problem: "Line 1 is a signal dated after its window closed.",
      })
    }
    const inTime = chainSignal(NO_SIGNALS, { ...late, ts: late.closeTs - 1 })
    expect(checkSignals([inTime]).ok).toBe(true)
  })
})

/** A line about an order, with another number of contracts in it. */
const sized = (line: SignalLine, qty: number): SignalLine =>
  JSON.parse(JSON.stringify(line), (key, value: unknown) =>
    key === "qty" || key === "filledQty" ? qty : value
  ) as SignalLine

describe("the signal log in the store", () => {
  it("holds an order as large as contracts can be counted, and what came of it", async () => {
    const lines = [signal(1), ...others.slice(1, 3)]
    const entries: SignalEntry[] = []
    for (const line of lines)
      entries.push(
        chainSignal(entries.at(-1) ?? NO_SIGNALS, sized(line, MOST_QTY))
      )
    await appendSignals(store, owner, entries.slice(0, 2))
    // The bot reads its own lines back before it adds one.
    await appendSignals(store, owner, entries.slice(2))
    expect(await readSignals(store, owner)).toEqual(entries)
    expect(await checkSignalLog(store, owner, headOf(entries))).toMatchObject({
      ok: true,
      count: 3,
    })
    for (const wrong of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1])
      for (const line of lines)
        expect(isSignalLine(sized(line, wrong)), String(wrong)).toBe(false)
  })

  it("is read back as it was written, across several files", async () => {
    const entries = chain(2 * SEGMENT + 7)
    await appendSignals(store, owner, entries.slice(0, 3))
    await appendSignals(store, owner, entries.slice(3, SEGMENT + 2))
    await appendSignals(store, owner, entries.slice(SEGMENT + 2))
    expect(await readSignals(store, owner)).toEqual(entries)
    const { documents } = await store.list("bot/owner/signals/")
    expect(documents.map(({ name }) => name)).toEqual([
      "bot/owner/signals/0000000001.jsonl",
      `bot/owner/signals/${String(SEGMENT + 1).padStart(10, "0")}.jsonl`,
      `bot/owner/signals/${String(2 * SEGMENT + 1).padStart(10, "0")}.jsonl`,
    ])
    expect(await checkSignalLog(store, owner, headOf(entries))).toMatchObject({
      ok: true,
      count: entries.length,
    })
    expect(await readSignals(store, owner, SEGMENT - 1, SEGMENT + 2)).toEqual(
      entries.slice(SEGMENT - 2, SEGMENT + 2)
    )
  })

  it("belongs to one person", async () => {
    await appendSignals(store, owner, chain(3))
    expect(await readSignals(store, other)).toEqual([])
  })

  it("takes the same lines twice and keeps them once", async () => {
    const entries = chain(9)
    await appendSignals(store, owner, entries.slice(0, 6))
    // After a crash the bot hands in what it had not seen arrive.
    await appendSignals(store, owner, entries.slice(4, 9))
    await appendSignals(store, owner, entries)
    await appendSignals(store, owner, [])
    expect(await readSignals(store, owner)).toEqual(entries)
  })

  it("refuses another line under a number that is taken", async () => {
    const entries = chain(5)
    await appendSignals(store, owner, entries)
    const rival = chainSignal(headOf(entries.slice(0, 4)), signal(77))
    await expect(appendSignals(store, owner, [rival])).rejects.toThrow(
      SignalConflict
    )
    expect(await readSignals(store, owner)).toEqual(entries)
  })

  it("refuses a line that does not follow the last one", async () => {
    const entries = chain(8)
    await appendSignals(store, owner, entries.slice(0, 3))
    // Line 4 is left out.
    await expect(
      appendSignals(store, owner, entries.slice(4, 6))
    ).rejects.toThrow(SignalConflict)
    // The right number, but after another line 3.
    const stray = chainSignal({ seq: 3, hash: "f".repeat(64) }, signal(4))
    await expect(appendSignals(store, owner, [stray])).rejects.toThrow(
      SignalConflict
    )
    expect(await readSignals(store, owner)).toEqual(entries.slice(0, 3))
  })

  it("adds nothing to a file that was tampered with", async () => {
    const entries = chain(5)
    await appendSignals(store, owner, entries.slice(0, 4))
    const name = "bot/owner/signals/0000000001.jsonl"
    const text = new TextDecoder().decode((await store.read(name))?.body)
    await store.write(name, text.split("\n").slice(1).join("\n"))
    await expect(appendSignals(store, owner, entries.slice(4))).rejects.toThrow(
      SignalConflict
    )
  })

  it("writes again when its first try met another writer, and keeps both", async () => {
    const entries = chain(6)
    await appendSignals(store, owner, entries.slice(0, 2))
    const swap = store.compareAndSwap.bind(store)
    let lost = 0
    // The answer to the first write is lost: it arrived, and the store says "somebody else was first".
    store.compareAndSwap = async (name, body, expected) => {
      const etag = await swap(name, body, expected)
      return lost++ === 0 ? null : etag
    }
    await appendSignals(store, owner, entries.slice(2))
    expect(await readSignals(store, owner)).toEqual(entries)
  })

  it("reads the file once when it is told what it wrote, and still finds a change", async () => {
    const entries = chain(6)
    const tail: LogTail = { last: null }
    const read = store.read.bind(store)
    let reads = 0
    store.read = (name) => {
      reads++
      return read(name)
    }
    await appendSignals(store, owner, entries.slice(0, 2), tail)
    await appendSignals(store, owner, entries.slice(2, 4), tail)
    await appendSignals(store, owner, entries.slice(3, 5), tail)
    expect(reads).toBe(1)
    expect(await readSignals(store, owner)).toEqual(entries.slice(0, 5))

    const name = "bot/owner/signals/0000000001.jsonl"
    const text = new TextDecoder().decode((await read(name))?.body)
    await store.write(name, text.split("\n").slice(1).join("\n"))
    await expect(
      appendSignals(store, owner, entries.slice(5), tail)
    ).rejects.toThrow(SignalConflict)
  })

  it("reads the newest lines without listing the whole log", async () => {
    const entries = chain(2 * SEGMENT + 7)
    await appendSignals(store, owner, entries)
    const read = store.read.bind(store)
    const names: string[] = []
    store.read = (name) => {
      names.push(name)
      return read(name)
    }
    store.list = () => Promise.reject(new Error("The log was listed."))
    // From the last lines of the second file on, without knowing where the log ends.
    expect(await readSignals(store, owner, 2 * SEGMENT - 1)).toEqual(
      entries.slice(2 * SEGMENT - 2)
    )
    expect(names).not.toContain("bot/owner/signals/0000000001.jsonl")
    expect(names.length).toBeLessThanOrEqual(6)
    names.length = 0
    expect(await readSignals(store, owner, 2, 5)).toEqual(entries.slice(1, 5))
    expect(names).toEqual(["bot/owner/signals/0000000001.jsonl"])
  })

  it("reads many files of a long log at once, and keeps their order", async () => {
    const entries = chain(6 * SEGMENT + 1)
    await appendSignals(store, owner, entries)
    const read = store.read.bind(store)
    let running = 0
    let most = 0
    store.read = async (name) => {
      most = Math.max(most, ++running)
      // The first ones answer last.
      const turns = 10 - Number(/(\d+)\.jsonl$/.exec(name)?.[1]) / SEGMENT
      for (let turn = 0; turn < turns; turn++) await Promise.resolve()
      const found = await read(name)
      running--
      return found
    }
    expect(await checkSignalLog(store, owner, headOf(entries))).toMatchObject({
      ok: true,
      count: entries.length,
    })
    expect(most).toBeGreaterThan(1)
  })

  it("shows a damaged file to the check as it is", async () => {
    const entries = chain(5)
    await appendSignals(store, owner, entries)
    const name = "bot/owner/signals/0000000001.jsonl"
    const lines = new TextDecoder()
      .decode((await store.read(name))?.body)
      .split("\n")
    lines[2] = lines[2]?.slice(0, -3) ?? ""
    await store.write(name, lines.join("\n"))
    expect((await readSignalLines(store, owner))[2]).toBe(null)
    expect(await checkSignalLog(store, owner, headOf(entries))).toMatchObject({
      ok: false,
      at: 3,
    })
    // Only sound lines are shown.
    expect((await readSignals(store, owner)).map(({ seq }) => seq)).toEqual([
      1, 2, 4, 5,
    ])
  })

  it("finds a whole file that was taken away", async () => {
    const entries = chain(2 * SEGMENT + 3)
    await appendSignals(store, owner, entries)
    await store.remove([
      `bot/owner/signals/${String(SEGMENT + 1).padStart(10, "0")}.jsonl`,
    ])
    expect(await checkSignalLog(store, owner, headOf(entries))).toMatchObject({
      ok: false,
      at: SEGMENT + 1,
    })
    await store.remove([
      `bot/owner/signals/${String(2 * SEGMENT + 1).padStart(10, "0")}.jsonl`,
    ])
    expect(await checkSignalLog(store, owner, headOf(entries))).toMatchObject({
      ok: false,
      at: null,
    })
  })
})
