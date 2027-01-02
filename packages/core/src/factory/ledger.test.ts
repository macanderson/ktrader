/** What a row of the ledger may hold, and what its chain shows. */
import { describe, expect, it } from "vitest"

import { chainProblem, nextRows } from "./ledger-chain"
import { draftProblem, lineAsKept } from "./ledger-check"
import { ADDRESS, linesIn, rowOfLine } from "./ledger"
import type { Draft, WrittenLine } from "./ledger"
import { freezeLine, idea, readingLines, ticket } from "./testing/rows"

const NOW = Date.UTC(2026, 10, 2)

const change = (draft: Draft, body: object): unknown => ({
  ...draft,
  body: { ...draft.body, ...body },
})

describe("a row", () => {
  it("is refused when its body does not fit its kind", () => {
    expect(draftProblem(idea("a"))).toBeNull()
    expect(draftProblem(ticket("t"))).toBeNull()
    for (const [draft, words] of [
      [change(idea("a"), { paysCents: "much" }), "paysCents"],
      [change(idea("a"), { payer: undefined }), "payer"],
      [change(idea("a"), { extra: 1 }), "extra"],
      [{ ...idea("a"), kind: "lesson" }, "text"],
      [{ ...idea("a"), kind: "guess" }, "kind"],
      [{ ...idea("a"), state: "waiting" }, "one of these states"],
      [{ ...idea("a"), cost: 0.5 }, "cost"],
      [{ ...idea("a"), id: "two words" }, "id"],
      [{ ...idea("a"), state: "asleep" }, "asleep"],
      [{ ...ticket("t"), state: "leased" }, "leased"],
      [null, "The row"],
    ] as const)
      expect(draftProblem(draft)).toContain(words)
    expect(() => nextRows(null, [{ ...idea("a"), rev: 0 }], NOW)).toThrow(
      "cannot be written"
    )
  })

  it("has no id that the loop or a line of the judge may need", () => {
    for (const id of [
      ...["ideas:1", "plants:2026-11", "test:a", "judge:a:new", "repair:x"],
      ...["freeze:0:a", "started:1", "reading:2", "forward:3", "witness:4"],
    ])
      expect(draftProblem(idea(id)), id).toContain("Put another word in front")
    for (const id of ["idea:1", "ideas", "papers:test:a"])
      expect(draftProblem(idea(id)), id).toBeNull()
    expect(draftProblem(ticket("test:a"))).toBeNull()
    // The loop puts words in front of it, and that is an id too.
    expect(draftProblem(idea("a".repeat(301)))).toContain("300")
    expect(draftProblem(ticket(`test:${"a".repeat(300)}`))).toBeNull()
  })

  it("keeps which items of a batch were planted under lock", () => {
    const sealed = { sealed: 1, key: "YQ==", iv: "YQ==", tag: "YQ==" }
    const plant = {
      ...{ id: "batch:2026-11", rev: 1, kind: "plant", state: "sealed" },
      ...{ by: "judge", cost: 0, usage: 0 },
      body: {
        ...{ batch: "2026-11", form: "p2", judge: "abc", check: null },
        key: { ...sealed, body: "YQ==" },
      },
    }
    expect(draftProblem(plant)).toBeNull()
    const open = [{ id: "1", kind: "fake", name: "a" }]
    for (const key of [open, { ...sealed, body: JSON.stringify(open) }])
      expect(
        draftProblem({ ...plant, body: { ...plant.body, key } })
      ).toContain("body.key")
  })

  it("holds every line of the judge, under the same id each time", () => {
    const head = { form: "p2", judge: "abc" }
    const check = {
      ...{ at: 2, statedRate: 0.01, fakes: 20, fakesPassed: [] },
      ...{ fakesBroken: [], plantsFound: ["p"], plantsMissed: [] },
    }
    const live = { earned: [], stopped: [], agreed: [], doubted: [] }
    const lines: WrittenLine[] = [
      {
        ...{ ...head, kind: "freeze", at: 0, id: "a", key: "k", program: "a" },
        ...{ commit: "c", parameters: [], variables: [], trades: ["S"] },
        ...{ reads: [], orders: "take", numbers: null, warmDays: 0 },
        ...{ mostContracts: 1, pace: { trades: 1, days: 1 }, openUntil: null },
      },
      {
        ...{ ...head, kind: "started", at: 1, ids: ["a"], days: [NOW] },
        ...{ seed: 1, isReplay: false },
      },
      {
        ...{ ...head, kind: "reading", at: 2, of: 1, tries: 1 },
        results: [{ id: "a", word: "passed", sees: 2 }],
        ...{ check, admits: true, numbers: { any: 1 } },
      },
      {
        ...{ ...head, kind: "refused", at: 2, of: 1, id: "b", why: "no" },
        hasRead: false,
      },
      {
        ...{ ...head, kind: "forward", at: 3, day: NOW, live: "saved" },
        ...{ ...live, missing: [], numbers: null },
      },
      {
        ...{ ...head, kind: "witness", at: 4, of: 3, words: [], ...live },
        missing: [],
      },
    ]
    const drafts = lines.map((line) => rowOfLine(line, "judge"))
    for (const draft of drafts) expect(draftProblem(draft)).toBeNull()
    expect(new Set(drafts.map(({ id }) => id)).size).toBe(lines.length)
    expect(linesIn(nextRows(null, drafts, NOW))).toEqual(lines)
    const [first] = drafts
    expect(draftProblem({ ...first, state: "in doubt" })).not.toBeNull()
    expect(draftProblem({ ...drafts[2], state: "in doubt" })).toBeNull()
  })

  it("keeps of a line of the judge what it knows, and a line with a wrong field stays wrong", () => {
    const lines = [freezeLine("c", "k"), ...readingLines("c", "passed", NOW)]
    for (const line of lines) {
      const sent = { ...line, run: "1", by: "a session", token: "t" }
      expect(draftProblem(rowOfLine(sent, "judge"))).not.toBeNull()
      expect(lineAsKept(sent)).toEqual(line)
    }
    const wrong = lineAsKept({ ...lines[0], warmDays: "many", run: "1" })
    expect(draftProblem(rowOfLine(wrong as never, "judge"))).toContain(
      "warmDays"
    )
    expect(lineAsKept({ kind: "start", at: 1 })).toEqual({
      ...{ kind: "start", at: 1 },
    })
  })

  it("names what lies outside by address", () => {
    for (const address of [
      "run:abc:order-1",
      "capture:2026-11-02:SERIES:1793577600000",
      "tape:kalshi:MARKET-1:1793577600000000000:12",
      "experiment:late-buyers",
    ])
      expect(address).toMatch(ADDRESS)
    for (const address of ["run:abc", "capture:today:S:1", "trade:1:2", "a"])
      expect(address).not.toMatch(ADDRESS)
  })
})

describe("the chain", () => {
  const rows = nextRows(
    null,
    [idea("a"), idea("b"), ticket("t"), { ...idea("a"), rev: 2 }],
    NOW
  )

  it("goes on where it ended, and its time never runs backwards", () => {
    expect(rows.map(({ place }) => place)).toEqual([1, 2, 3, 4])
    const last = rows[3] ?? null
    const more = nextRows(last, [idea("c")], NOW - 5_000)
    expect(more[0]).toMatchObject({ place: 5, ts: NOW })
    expect(chainProblem(null, [...rows, ...more])).toBeNull()
    expect(chainProblem(last, more)).toBeNull()
  })

  it("says the same after Postgres has put the keys in another order", () => {
    const turned = rows.map((row) => ({
      ...row,
      body: Object.fromEntries(Object.entries(row.body).reverse()),
    })) as typeof rows
    expect(chainProblem(null, turned)).toBeNull()
  })

  it("shows a row that was changed, taken out or moved", () => {
    const changed = rows.map((row) =>
      row.place === 2 ? { ...row, by: "somebody else" } : row
    )
    expect(chainProblem(null, changed)).toContain("place 2")
    expect(chainProblem(null, rows.toSpliced(1, 1))).toContain("place 3")
    const [a, b, ...rest] = rows
    if (!a || !b) throw new Error("There are rows.")
    expect(chainProblem(null, [b, a, ...rest])).not.toBeNull()
    expect(chainProblem(null, rows.slice(1))).not.toBeNull()
  })
})
