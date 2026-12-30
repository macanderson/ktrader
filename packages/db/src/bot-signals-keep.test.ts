import type { SignalEntry, SignalHead, SignalLine } from "@ktrader/core"
import { beforeEach, describe, expect, it } from "vitest"

import { type DocumentStore, memoryStore } from "./blob"
import {
  appendSignals,
  chainSignal,
  CHECKPOINT_LINES,
  checkpointsOf,
  checkSignalLog,
  NO_SIGNALS,
  readSignalLines,
  readSignals,
  SEGMENT,
  SignalWorkStopped,
} from "./bot-signals"
import { monthFile, nameOf } from "./bot-signals-files"
import { joinMonths, keepSignalLog } from "./bot-signals-keep"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const FOLDER = "bot/owner/signals/"
const all = { all: true }

let store: DocumentStore
beforeEach(() => {
  store = memoryStore()
})

const note = (ts: number, text: string): SignalLine => ({
  kind: "stop",
  ts,
  runId: "run-1",
  reason: "drawdown",
  note: text,
})

/** `count` lines after `head`, written at `ts`. */
function lines(count: number, head: SignalHead, ts: number): SignalEntry[] {
  const entries: SignalEntry[] = []
  for (let n = 0; n < count; n++) {
    const entry = chainSignal(head, note(ts, `Line ${head.seq + 1}`))
    entries.push(entry)
    head = entry
  }
  return entries
}

const headOf = (entries: readonly SignalEntry[]): SignalHead => {
  const last = entries.at(-1)
  return last ? { seq: last.seq, hash: last.hash } : NO_SIGNALS
}

const textOf = (entries: readonly SignalEntry[]): string =>
  entries.map((entry) => `${JSON.stringify(entry)}\n`).join("")

const during = (month: string): number => Date.parse(`${month}-10T12:00:00Z`)

/** Writes this many files of each month, and seven lines of the last month on top. */
async function write(
  months: Record<string, number>,
  into = store
): Promise<SignalEntry[]> {
  const entries: SignalEntry[] = []
  for (const [month, files] of Object.entries(months))
    entries.push(...lines(files * SEGMENT, headOf(entries), during(month)))
  const last = Object.keys(months).at(-1) ?? "2026-12"
  entries.push(...lines(7, headOf(entries), during(last)))
  await appendSignals(into, owner, entries)
  return entries
}

async function names(of = store): Promise<string[]> {
  const { documents } = await of.list(FOLDER)
  return documents.map(({ name }) => name.slice(FOLDER.length))
}

/** The same store, and what was asked of it. */
function counted(of: DocumentStore) {
  const asked = { reads: [] as string[], lists: 0, writes: [] as string[] }
  const seen: DocumentStore = {
    ...of,
    read(name) {
      asked.reads.push(name.slice(FOLDER.length))
      return of.read(name)
    },
    list(prefix, next) {
      asked.lists++
      return of.list(prefix, next)
    },
    compareAndSwap(name, body, etag) {
      asked.writes.push(name.slice(FOLDER.length))
      return of.compareAndSwap(name, body, etag)
    },
  }
  return { seen, asked }
}

async function change(
  name: string,
  how: (text: string) => string
): Promise<void> {
  const found = await store.read(FOLDER + name)
  if (!found) throw new Error(`There is no ${name}.`)
  await store.write(FOLDER + name, how(new TextDecoder().decode(found.body)))
}

const small = (first: number): string =>
  nameOf(owner, first).slice(FOLDER.length)

const JANUARY = during("2027-01")
const FEW = { kept: 2, most: 100 }

describe("the checkpoints of the signal log", () => {
  it("are left behind by a check that passed, and the next check begins at the newest", async () => {
    const entries = await write({ "2026-12": 25 })
    const first = await checkSignalLog(store, owner, headOf(entries))
    expect(first).toEqual({
      ok: true,
      count: entries.length,
      head: headOf(entries),
      at: null,
      problem: null,
      checkpoint: null,
      notes: [],
    })
    const saved = await store.read(checkpointsOf(owner))
    expect(JSON.parse(new TextDecoder().decode(saved?.body))).toEqual({
      version: 1,
      checkpoints: [2_000, 4_000].map((seq) => ({
        seq,
        hash: entries[seq - 1]?.hash,
        since: 0,
      })),
    })

    const { seen, asked } = counted(store)
    expect(await checkSignalLog(seen, owner, headOf(entries))).toMatchObject({
      ok: true,
      checkpoint: 4_000,
      // The file that ends with the checkpoint is read again, and all that come after it.
      count: entries.length - 4_000 + SEGMENT,
      head: headOf(entries),
      notes: [],
    })
    expect(asked.reads).not.toContain(small(1))
    expect(asked.reads).toContain(small(4_000 - SEGMENT + 1))
    expect(asked.lists).toBe(0)
    // Nothing new to remember.
    expect(asked.writes).toEqual([])
  })

  it("say from where the check that wrote them began", async () => {
    const entries = await write({ "2026-12": 12 })
    await checkSignalLog(store, owner, headOf(entries))
    const more = lines(CHECKPOINT_LINES, headOf(entries), JANUARY)
    await appendSignals(store, owner, more)
    await checkSignalLog(store, owner)
    const saved = await store.read(checkpointsOf(owner))
    expect(JSON.parse(new TextDecoder().decode(saved?.body))).toMatchObject({
      checkpoints: [
        { seq: 2_000, since: 0 },
        { seq: 4_000, since: 2_000 },
      ],
    })
  })

  it("are not left behind by a check that failed", async () => {
    const entries = await write({ "2026-12": 15 })
    await change(small(2_601), (text) => text.replace("Line 2700", "Line 0"))
    const check = await checkSignalLog(store, owner, headOf(entries))
    expect(check).toMatchObject({ ok: false, at: 2_700 })
    expect(await store.read(checkpointsOf(owner))).toBe(null)
  })

  it("do not hide a changed line before them from the check of everything", async () => {
    const entries = await write({ "2026-12": 25 })
    await checkSignalLog(store, owner, headOf(entries))
    await change(small(1_001), (text) => text.replace("Line 1005", "Line 1"))
    // This is what a check from a checkpoint cannot see.
    expect(await checkSignalLog(store, owner, headOf(entries))).toMatchObject({
      ok: true,
      checkpoint: 4_000,
    })
    expect(
      await checkSignalLog(store, owner, headOf(entries), all)
    ).toMatchObject({
      ok: false,
      at: 1_005,
      checkpoint: null,
      problem: "Line 1005 was changed after it was written.",
    })
  })

  it("do not hide a changed line in a month's file either", async () => {
    // Line 1,005 is another one than the bot wrote, and its month was joined by somebody who made the bytes fit.
    const entries = await write({ "2026-11": 22, "2026-12": 3 })
    await checkSignalLog(store, owner, headOf(entries))
    await joinMonths(store, owner, JANUARY, undefined, FEW)
    const month = monthFile(owner, { month: "2026-11", from: 1, to: 4_400 })
    const changed = entries.map((entry) =>
      entry.seq === 1_005 ? { ...entry, line: note(0, "Another") } : entry
    )
    const { gzipSync } = await import("node:zlib")
    await store.write(month.name, gzipSync(textOf(changed.slice(0, 4_400))))
    expect(
      await checkSignalLog(store, owner, headOf(entries), all)
    ).toMatchObject({ ok: false, at: 1_005 })
  })

  it("find a change after them, and lines cut off the end", async () => {
    const entries = await write({ "2026-12": 25 })
    await checkSignalLog(store, owner, headOf(entries))
    const last = small(5_001)
    const whole = new TextDecoder().decode(
      (await store.read(FOLDER + last))?.body
    )
    await change(last, (text) => text.split("\n").slice(0, 3).join("\n"))
    expect(await checkSignalLog(store, owner, headOf(entries))).toMatchObject({
      ok: false,
      at: null,
      checkpoint: 4_000,
    })
    await store.write(FOLDER + last, whole)
    await change(small(4_201), (text) => text.replace("Line 4300", "Line 0"))
    expect(await checkSignalLog(store, owner, headOf(entries))).toMatchObject({
      ok: false,
      at: 4_300,
    })
    // A file that is gone, with and without the bot's word for the end.
    await store.remove([FOLDER + small(4_201)])
    for (const expected of [headOf(entries), null])
      expect(await checkSignalLog(store, owner, expected)).toMatchObject({
        ok: false,
        at: 4_201,
        checkpoint: 4_000,
        problem: "Line 4201 is missing: line 4401 comes in its place.",
      })
  })

  it.each<[string, (entries: SignalEntry[]) => Promise<void>]>([
    [
      "names another hash",
      async () =>
        change("checkpoints.json", (text) =>
          text.replace(/("seq":4000,"hash":")[0-9a-f]{4}/, "$10000")
        ),
    ],
    [
      "stands at a line of another log",
      async () => {
        // The same number of lines, and none of them the same.
        const others = lines(5_007, NO_SIGNALS, JANUARY)
        for (let first = 1; first <= 5_007; first += SEGMENT)
          await store.write(
            nameOf(owner, first),
            textOf(others.slice(first - 1, first - 1 + SEGMENT))
          )
      },
    ],
  ])(
    "count for nothing when the newest one %s: everything is read, and new ones are written",
    async (_name, spoil) => {
      const entries = await write({ "2026-12": 25 })
      await checkSignalLog(store, owner, headOf(entries))
      await spoil(entries)
      const check = await checkSignalLog(store, owner)
      expect(check).toMatchObject({
        ok: true,
        count: entries.length,
        checkpoint: null,
      })
      expect(check.notes[0]).toBe(
        "The checkpoint at line 4000 does not fit the log, so the check read every line from the first one on."
      )
      expect(await checkSignalLog(store, owner)).toMatchObject({
        ok: true,
        checkpoint: 4_000,
        notes: [],
      })
    }
  )

  it("count for nothing when an older one is wrong and a check of everything comes by", async () => {
    const entries = await write({ "2026-12": 25 })
    await checkSignalLog(store, owner, headOf(entries))
    await change("checkpoints.json", (text) =>
      text.replace(/("seq":2000,"hash":")[0-9a-f]{4}/, "$10000")
    )
    const check = await checkSignalLog(store, owner, headOf(entries), all)
    expect(check.ok).toBe(true)
    expect(check.notes).toEqual([
      "The checkpoint at line 2000 does not fit the log. A new one takes its place.",
    ])
    expect(
      (await checkSignalLog(store, owner, headOf(entries), all)).notes
    ).toEqual([])
  })

  it.each([
    "",
    "{",
    '{"version":2,"checkpoints":[]}',
    '{"version":1,"checkpoints":[{"seq":4001,"hash":"x","since":0}]}',
  ])("are left alone when they cannot be read: %j", async (text) => {
    const entries = await write({ "2026-12": 25 })
    await store.write(checkpointsOf(owner), text)
    const check = await checkSignalLog(store, owner, headOf(entries))
    expect(check).toMatchObject({
      ok: true,
      count: entries.length,
      checkpoint: null,
    })
    expect(check.notes).toEqual([
      "The checkpoints in bot/owner/signals/checkpoints.json cannot be read, so the check read every line from the first one on.",
    ])
    expect(await checkSignalLog(store, owner, headOf(entries))).toMatchObject({
      checkpoint: 4_000,
      notes: [],
    })
  })

  it("prove nothing when the log is gone", async () => {
    const entries = await write({ "2026-12": 25 })
    await checkSignalLog(store, owner, headOf(entries))
    const gone = (await names()).filter((name) => name.endsWith(".jsonl"))
    await store.remove(gone.map((name) => FOLDER + name))
    expect(await checkSignalLog(store, owner, headOf(entries))).toMatchObject({
      ok: false,
      count: 0,
    })
    // Without the bot's word for the end an empty log is a sound one, but not without a word about it.
    const check = await checkSignalLog(store, owner)
    expect(check).toMatchObject({ ok: true, count: 0, head: NO_SIGNALS })
    expect(check.notes.at(-1)).toContain(
      "There is a checkpoint at line 4000, but the log ends at line 0."
    )
  })

  it("do not fail a check when they cannot be saved", async () => {
    const entries = await write({ "2026-12": 11 })
    store.compareAndSwap = () => Promise.reject(new Error("No answer."))
    const check = await checkSignalLog(store, owner, headOf(entries))
    expect(check.ok).toBe(true)
    expect(check.notes).toEqual([
      "The new checkpoints could not be saved, so the next check has more lines to read.",
    ])
  })

  it("are used although the bot's status is a moment older", async () => {
    const entries = await write({ "2026-12": 20 })
    await checkSignalLog(store, owner, headOf(entries))
    const before = headOf(entries.slice(0, 3_990))
    expect(await checkSignalLog(store, owner, before)).toMatchObject({
      ok: true,
      checkpoint: 2_000,
      head: headOf(entries),
      notes: [],
    })
  })
})

describe("a signal log of five years", () => {
  const FILES = 70_000
  const NOW = during("2031-12")
  /** The newest checkpoint: the bot leaves one behind at least every ten files. */
  const CHECKED = (FILES - 20) * SEGMENT
  const checked = { seq: CHECKED, hash: "" }

  /**
   * A log of 70,000 files. The lines from the checkpoint on are real. Every file
   * before it is in the list and holds nothing of use, so a check that needs one
   * of them fails.
   */
  async function longLog(old: string[]) {
    const real = lines(
      21 * SEGMENT + 57,
      { seq: CHECKED - SEGMENT, hash: "a".repeat(64) },
      NOW
    )
    for (let n = 0; n < real.length; n += SEGMENT)
      await store.write(
        nameOf(owner, CHECKED - SEGMENT + 1 + n),
        textOf(real.slice(n, n + SEGMENT))
      )
    checked.hash = real[SEGMENT - 1]?.hash ?? ""
    await store.write(
      checkpointsOf(owner),
      JSON.stringify({ version: 1, checkpoints: [{ ...checked, since: 0 }] })
    )
    const newest = (await store.list(FOLDER)).documents
    const listed = [...old.map((name) => ({ name, etag: "" })), ...newest]
    const { read } = store
    store.read = (name) =>
      old.includes(name)
        ? Promise.resolve({ body: new Uint8Array([1]), etag: "" })
        : read(name)
    // The real store lists a thousand names at a time.
    store.list = (_prefix, next) => {
      const from = Number(next ?? 0)
      const to = from + 1_000
      return Promise.resolve({
        documents: listed.slice(from, to),
        next: to < listed.length ? String(to) : null,
      })
    }
    expect(listed.length).toBe(old.length + newest.length)
    return { head: headOf(real), newest: newest.length }
  }

  it("is checked with a few dozen reads", async () => {
    const old = Array.from({ length: FILES - 21 }, (_, n) =>
      nameOf(owner, n * SEGMENT + 1)
    )
    const { head, newest } = await longLog(old)
    // The files, one that the bot has just begun, and the checkpoints.
    expect(old.length + newest).toBe(FILES + 2)
    const { seen, asked } = counted(store)
    const check = await checkSignalLog(seen, owner, head)
    expect(check).toMatchObject({ ok: true, checkpoint: CHECKED, head })
    expect(asked.lists).toBe(0)
    expect(asked.reads.length).toBeLessThanOrEqual(30)

    // The newest lines, as the Bot page asks for them.
    asked.reads.length = 0
    const shown = await readSignals(seen, owner, head.seq - 99)
    expect(shown.map(({ seq }) => seq)).toEqual(
      Array.from({ length: 100 }, (_, n) => head.seq - 99 + n)
    )
    expect(asked.lists).toBe(0)
    expect(asked.reads.length).toBeLessThanOrEqual(6)
  })

  it("is checked with a few dozen reads by a bot that has lost its books, once the old months are joined", async () => {
    // 59 months of 1,160 files each. The rest is in small files.
    const JOINED = 59
    const EACH = 1_160 * SEGMENT
    const months = Array.from({ length: JOINED }, (_, n) => {
      const month = new Date(Date.UTC(2027, n, 1)).toISOString().slice(0, 7)
      return monthFile(owner, {
        month,
        from: n * EACH + 1,
        to: (n + 1) * EACH,
      }).name
    })
    const old: string[] = []
    for (let n = JOINED * EACH + 1; n <= CHECKED - SEGMENT; n += SEGMENT)
      old.push(nameOf(owner, n))
    const { head } = await longLog([...months, ...old])
    const { seen, asked } = counted(store)
    // Nobody can tell it where the log ends.
    const check = await checkSignalLog(seen, owner)
    expect(check).toMatchObject({ ok: true, checkpoint: CHECKED, head })
    expect(asked.lists).toBeLessThanOrEqual(3)
    expect(asked.lists + asked.reads.length).toBeLessThanOrEqual(30)
    expect(asked.reads.filter((name) => name.startsWith("months/"))).toEqual([])
  })
})

describe("the files of past months", () => {
  const YEAR = { "2026-10": 3, "2026-11": 4, "2026-12": 5, "2027-01": 3 }
  const JOINED = [
    "months/2026-10-0000000001-0000000600.jsonl.gz",
    "months/2026-11-0000000601-0000001400.jsonl.gz",
    "months/2026-12-0000001401-0000002400.jsonl.gz",
  ]

  it("hold every line of the month as it was, one file for each", async () => {
    const entries = await write(YEAR)
    const before = await readSignalLines(store, owner)
    const { joined, problems } = await joinMonths(
      store,
      owner,
      JANUARY,
      undefined,
      FEW
    )
    expect(problems).toEqual([])
    expect(joined.map(({ name }) => name.slice(FOLDER.length))).toEqual(JOINED)
    expect(await names()).toEqual([
      small(2_401),
      small(2_601),
      small(2_801),
      small(3_001),
      ...JOINED,
    ])
    expect(await readSignalLines(store, owner)).toEqual(before)
    expect(before).toEqual(entries)
    // By name as well, from the middle of one month to the middle of another.
    expect(await readSignals(store, owner, 350, 1_450)).toEqual(
      entries.slice(349, 1_450)
    )
    expect(await checkSignalLog(store, owner, headOf(entries))).toMatchObject({
      ok: true,
      count: entries.length,
      notes: [],
    })
    // The bot goes on adding lines, and a second run finds nothing to do.
    const more = lines(300, headOf(entries), JANUARY)
    await appendSignals(store, owner, more)
    const again = await joinMonths(store, owner, JANUARY, undefined, FEW)
    expect(again).toEqual({ joined: [], problems: [] })
    expect(await readSignals(store, owner)).toEqual([...entries, ...more])
  })

  it("leave out the month that is not over, and the newest files", async () => {
    await write(YEAR)
    const december = during("2026-12")
    await joinMonths(store, owner, december, undefined, FEW)
    expect(
      (await names()).filter((name) => name.startsWith("months/"))
    ).toEqual(JOINED.slice(0, 2))
    // December is over now, but one of its files is among the newest ones that stay.
    await joinMonths(store, owner, JANUARY, undefined, { kept: 5, most: 100 })
    expect(await names()).not.toContain(JOINED[2])
    await joinMonths(store, owner, JANUARY, undefined, { kept: 4, most: 100 })
    expect(await names()).toContain(JOINED[2])
  })

  it("wait until a file of another month follows", async () => {
    await write({ "2026-11": 6 })
    const kept = { kept: 1, most: 100 }
    await joinMonths(store, owner, JANUARY, undefined, kept)
    expect(await names()).toHaveLength(7)
  })

  it("are more than one for a month with very many lines", async () => {
    const entries = await write({ "2026-12": 5, "2027-01": 3 })
    await joinMonths(store, owner, JANUARY, undefined, { kept: 2, most: 2 })
    expect(
      (await names()).filter((name) => name.startsWith("months/"))
    ).toEqual([
      "months/2026-12-0000000001-0000000400.jsonl.gz",
      "months/2026-12-0000000401-0000000800.jsonl.gz",
      "months/2026-12-0000000801-0000001000.jsonl.gz",
    ])
    expect(await readSignals(store, owner)).toEqual(entries)
  })

  /** A store that answers `asks` times and then never again. With `arrives` the last thing asked is still done. */
  function dying(of: DocumentStore, asks: number, arrives: boolean) {
    let left = asks
    const through = async <T>(work: () => Promise<T>): Promise<T> => {
      if (left-- > 0) return work()
      if (left === -1 && arrives) await work()
      throw new Error("The process was stopped.")
    }
    return {
      ...of,
      read: (name) => through(() => of.read(name)),
      list: (prefix, next) => through(() => of.list(prefix, next)),
      compareAndSwap: (name, body, etag) =>
        through(() => of.compareAndSwap(name, body, etag)),
      remove: (gone) =>
        through(async () => {
          // Cut off in the middle: some are gone, and not the first ones.
          await of.remove(left === -1 ? gone.filter((_, n) => n % 2) : gone)
        }),
    } satisfies DocumentStore
  }

  it.each([false, true])(
    "lose and double no line wherever the work is cut off (the last request arrives: %s)",
    async (arrives) => {
      let stops = 0
      for (let asks = 0; ; asks++) {
        store = memoryStore()
        const entries = await write({
          "2026-11": 3,
          "2026-12": 2,
          "2027-01": 3,
        })
        const work = joinMonths(
          dying(store, asks, arrives),
          owner,
          JANUARY,
          undefined,
          FEW
        )
        const isDone = await work.then(
          () => true,
          () => false
        )
        // What a reader finds at this moment, by the list and by the names.
        expect(await readSignals(store, owner)).toEqual(entries)
        expect(await readSignals(store, owner, 150, 1_250)).toEqual(
          entries.slice(149, 1_250)
        )
        expect(
          await checkSignalLog(store, owner, headOf(entries), all)
        ).toMatchObject({ ok: true, count: entries.length })
        // The next run brings it to its end.
        const next = await joinMonths(store, owner, JANUARY, undefined, FEW)
        expect(next.problems).toEqual([])
        expect(
          (await names()).filter((name) => name !== "checkpoints.json")
        ).toEqual([
          small(1_001),
          small(1_201),
          small(1_401),
          small(1_601),
          "months/2026-11-0000000001-0000000600.jsonl.gz",
          "months/2026-12-0000000601-0000001000.jsonl.gz",
        ])
        expect(await readSignals(store, owner)).toEqual(entries)
        if (isDone) break
        stops++
      }
      expect(stops).toBeGreaterThan(20)
    }
  )

  it.each([1, 150])(
    "are found by a reader that began before they were made (from line %i)",
    async (from) => {
      let isOver = false
      for (let turn = 1; !isOver; turn++) {
        store = memoryStore()
        const entries = await write({
          "2026-11": 23,
          "2026-12": 2,
          "2027-01": 3,
        })
        let asked = 0
        isOver = true
        const before = async (): Promise<void> => {
          if (++asked !== turn) return
          isOver = false
          await joinMonths(store, owner, JANUARY, undefined, FEW)
        }
        // All months are joined right before what this reader asks for in this turn.
        const reader: DocumentStore = {
          ...store,
          read: async (name) => {
            await before()
            return store.read(name)
          },
          list: async (prefix, next) => {
            await before()
            return store.list(prefix, next)
          },
        }
        expect(await readSignals(reader, owner, from)).toEqual(
          entries.slice(from - 1)
        )
      }
    }
  )

  it("are made again from the small files when one is cut off", async () => {
    const entries = await write(YEAR)
    const name = JOINED[0] ?? ""
    // It was written, and never read back.
    await joinMonths(store, owner, JANUARY, undefined, FEW)
    const whole = (await store.read(FOLDER + name))?.body ?? new Uint8Array()
    store = memoryStore()
    await write(YEAR)
    await store.write(FOLDER + name, whole.slice(0, whole.length / 2))
    expect(await readSignals(store, owner)).toEqual(entries)
    const { joined, problems } = await joinMonths(
      store,
      owner,
      JANUARY,
      undefined,
      FEW
    )
    expect(problems).toEqual([])
    expect(joined).toHaveLength(3)
    expect((await store.read(FOLDER + name))?.body).toEqual(whole)
    expect(await readSignals(store, owner)).toEqual(entries)
  })

  it("are left alone when one is cut off and small files are gone, and the check says which", async () => {
    const entries = await write(YEAR)
    await joinMonths(store, owner, JANUARY, undefined, FEW)
    const name = FOLDER + (JOINED[1] ?? "")
    const whole = (await store.read(name))?.body ?? new Uint8Array()
    await store.write(name, whole.slice(0, whole.length - 20))
    // One small file is still there.
    await store.write(nameOf(owner, 801), textOf(entries.slice(800, 1_000)))
    const before = await names()
    const { joined, problems } = await joinMonths(
      store,
      owner,
      JANUARY,
      undefined,
      FEW
    )
    expect(joined).toEqual([])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(
      `The file ${name} is not right, so no small file was removed.`
    )
    expect(await names()).toEqual(before)
    const check = await checkSignalLog(store, owner, headOf(entries), all)
    expect(check.ok).toBe(false)
    expect(check.at).toBeGreaterThan(600)
    expect(check.at).toBeLessThanOrEqual(1_401)
    expect(check.problem).toContain(`The file ${name} is cut off or damaged`)
    // The lines of the small file and of every other month are still shown.
    const shown = (await readSignals(store, owner)).map(({ seq }) => seq)
    expect(shown).toEqual(expect.arrayContaining([600, 801, 1_000, 1_401]))
  })

  it("are not trusted when they hold other lines than the small files", async () => {
    const entries = await write(YEAR)
    const { gzipSync } = await import("node:zlib")
    const others = lines(600, NO_SIGNALS, during("2026-10"))
    others[599] = chainSignal(
      headOf(others.slice(0, 599)),
      note(during("2026-10"), "Another")
    )
    const name = FOLDER + (JOINED[0] ?? "")
    await store.write(name, gzipSync(textOf(others)))
    await joinMonths(store, owner, JANUARY, undefined, FEW)
    expect(await readSignals(store, owner)).toEqual(entries)
  })

  it("are not made from a file that is damaged, and the other months are joined all the same", async () => {
    const entries = await write(YEAR)
    await change(small(801), (text) => text.replace("Line 900", "Line 0"))
    const damaged = await readSignalLines(store, owner)
    const { joined, problems } = await joinMonths(
      store,
      owner,
      JANUARY,
      undefined,
      FEW
    )
    expect(joined.map(({ month }) => month)).toEqual(["2026-10", "2026-12"])
    expect(problems).toEqual([
      "The files with the lines 601 to 1400 of 2026-11 were not joined and stay as they are. Line 900 was changed after it was written.",
    ])
    expect(await readSignalLines(store, owner)).toEqual(damaged)
    expect(await checkSignalLog(store, owner, headOf(entries))).toMatchObject({
      ok: false,
      at: 900,
    })
  })

  it("are not made over a hole in the log", async () => {
    await write(YEAR)
    await store.remove([nameOf(owner, 801)])
    const before = await readSignalLines(store, owner)
    const { problems } = await joinMonths(store, owner, JANUARY, undefined, FEW)
    expect(problems).toEqual([
      "The files with the lines 601 to 800 of 2026-11 were not joined and stay as they are. Line 801 is missing.",
    ])
    expect(await readSignalLines(store, owner)).toEqual(before)
  })

  it("wait for the next time when the bot has to stop", async () => {
    const entries = await write(YEAR)
    for (let looks = 0; looks < 12; looks++) {
      let left = looks
      await expect(
        keepSignalLog(
          store,
          owner,
          headOf(entries),
          JANUARY,
          () => left-- > 0,
          FEW
        )
      ).rejects.toThrow(SignalWorkStopped)
      expect(await readSignals(store, owner)).toEqual(entries)
    }
    const { check, joined, problems } = await keepSignalLog(
      store,
      owner,
      headOf(entries),
      JANUARY,
      undefined,
      FEW
    )
    expect(check).toMatchObject({ ok: true, count: entries.length })
    expect(joined).toHaveLength(3)
    expect(problems).toEqual([])
  })
})
