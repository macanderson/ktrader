/**
 * The tests of the stored list of candidate rules, in these parts:
 *
 * 1. `readCandidateList`: an empty, a sound, an unreadable and a hand-changed list
 * 2. `writeCandidateDown`: two writers, a lost answer, each refusal, and the door
 *    (`candidate-door.test.ts`), which is asked once
 * 3. `wouldWriteCandidateDown`: the same answers, with nothing written
 * 4. the stored document: what it holds
 * 5. a list as it was stored when the form c1 was new: `fixtures/candidates-c1.txt`
 *    has to stay readable
 */
import { readFileSync } from "node:fs"

import { FAVORITES, FAVORITES_PAY_MORE } from "@ktrader/core/rules/favorites"
import { LEARNED_ODDS } from "@ktrader/core/rules/learned-odds"
import { toRule } from "@ktrader/core/strategy/body"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { readBody } from "@ktrader/core/strategy/upgrade"
import {
  addCandidate,
  type CandidateEntry,
  candidateListProblem,
  type CandidateWish,
} from "@ktrader/core/watch/candidate-list"
import { type DocumentStore, memoryStore } from "@ktrader/db"
import { BITCOIN_15M, UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import { candidateRuleProblem, candidateSeriesOf } from "./candidate-door"
import {
  candidateListDocument,
  readCandidateList,
  wouldWriteCandidateDown,
  writeCandidateDown,
} from "./candidate-store"
import { blobLike } from "./jobs/testing/market"
import { seriesOfMarket } from "./strategies"
import { saveFirstDays } from "./testing/candidate-days"

const NOW = Date.UTC(2027, 0, 5, 12)
const MINUTE = 60_000
const NAME = "watch/candidates.json"

/** Two series that count from an entry on. Bitcoin's 15-minute series, the first of all, counts from a later day. */
const [ONE, OTHER] = UPDOWN_SERIES.slice(1).map(({ series }) => series) as [
  string,
  string,
]
const BITCOIN = BITCOIN_15M.series

const wish = (
  rule: unknown,
  more: Partial<CandidateWish> = {}
): CandidateWish => ({
  rule,
  series: [ONE],
  line: 0,
  claim: "The side that costs 70¢ or more wins more often than its price says.",
  by: { kind: "agent", id: "shepherd" },
  ...more,
})

/** A clock that stands at this time. */
const at = (ts: number) => (): number => ts

/** What the document holds, byte for byte. Null while there is none. */
const stored = async (store: DocumentStore): Promise<string | null> => {
  const found = await store.read(NAME)
  return found && new TextDecoder().decode(found.body)
}

/** A store in which every up-or-down series has a saved day: the door of the list asks for one. */
async function keptStore(): Promise<DocumentStore> {
  const store = blobLike()
  await saveFirstDays(store)
  return store
}

/** The same with these wishes written down, a minute apart. Fails the test when one is refused. */
async function storeWith(...wishes: CandidateWish[]): Promise<DocumentStore> {
  const store = await keptStore()
  for (const [i, one] of wishes.entries()) {
    const written = await writeCandidateDown(store, one, at(NOW + i * MINUTE))
    if (!written.ok) throw new Error(written.problem)
  }
  return store
}

/** What a refused wish answers. Fails the test when it was written down. */
async function refusal(
  store: DocumentStore,
  one: CandidateWish,
  ts = NOW + 60 * MINUTE
) {
  const before = await stored(store)
  const written = await writeCandidateDown(store, one, at(ts))
  if (written.ok) throw new Error("It was written down.")
  // A refusal never touches the document.
  expect(await stored(store)).toBe(before)
  return written
}

describe("readCandidateList", () => {
  it("reads an empty list while nothing was written down", async () => {
    expect(await readCandidateList(blobLike())).toEqual({
      entries: [],
      problem: null,
    })
  })

  it("reads what was written down, oldest first, as a sound list", async () => {
    const store = await storeWith(
      wish(FAVORITES),
      wish(FAVORITES_PAY_MORE, { by: { kind: "person", id: "user-1" } })
    )
    const { entries, problem } = await readCandidateList(store)

    expect(problem).toBeNull()
    expect(entries.map(({ place, ts, by }) => [place, ts, by.kind])).toEqual([
      [1, NOW, "agent"],
      [2, NOW + MINUTE, "person"],
    ])
    expect(candidateListProblem(entries)).toBeNull()
  })

  it("says that a document which is no list cannot be read, and shows no entry of it", async () => {
    for (const body of ["{", "[]", '{"entries":[{"place":1}]}']) {
      const store = blobLike()
      await store.write(NAME, body)
      const read = await readCandidateList(store)
      expect(read.entries, body).toEqual([])
      expect(read.problem, body).toMatch(/cannot be read/)
    }
  })

  it("shows the entries of a list that was changed by hand, and names the place", async () => {
    const store = await storeWith(wish(FAVORITES), wish(FAVORITES_PAY_MORE))
    const record = JSON.parse((await stored(store)) ?? "") as {
      entries: { claim: string }[]
    }
    record.entries[1]!.claim = "Another claim, written after the results."
    await store.write(NAME, JSON.stringify(record))

    const { entries, problem } = await readCandidateList(store)
    expect(entries).toHaveLength(2)
    expect(problem).toMatch(/place 2\b/)
  })
})

describe("writeCandidateDown", () => {
  it("answers with the entry and the list that now holds it", async () => {
    const store = await keptStore()
    const first = await writeCandidateDown(store, wish(FAVORITES), at(NOW))
    const second = await writeCandidateDown(
      store,
      wish(LEARNED_ODDS, { series: [OTHER, ONE], line: 100 }),
      at(NOW + MINUTE)
    )
    if (!first.ok || !second.ok) throw new Error("A candidate was refused.")

    expect(first.entry.place).toBe(1)
    expect(second.entry).toMatchObject({
      place: 2,
      ts: NOW + MINUTE,
      series: [ONE, OTHER].sort(),
      line: 100,
    })
    expect(second.entries).toEqual((await readCandidateList(store)).entries)
  })

  it("gives two writers at once two places", async () => {
    const store = await keptStore()
    const written = await Promise.all([
      writeCandidateDown(store, wish(FAVORITES), at(NOW)),
      writeCandidateDown(store, wish(FAVORITES_PAY_MORE), at(NOW)),
      writeCandidateDown(store, wish(LEARNED_ODDS), at(NOW)),
    ])

    expect(
      written.map((one) => (one.ok ? one.entry.place : one.problem)).sort()
    ).toEqual([1, 2, 3])
    const { entries, problem } = await readCandidateList(store)
    expect(problem).toBeNull()
    expect(entries).toHaveLength(3)
  })

  it("writes a candidate once when the answer to its write was lost", async () => {
    const inner = await keptStore()
    let lost = 0
    const store: DocumentStore = {
      ...inner,
      // The write arrives, and its answer does not: it reads as "somebody else was first".
      async compareAndSwap(name, body, expected) {
        const etag = await inner.compareAndSwap(name, body, expected)
        if (etag === null || lost > 0) return etag
        lost++
        return null
      },
    }
    const written = await writeCandidateDown(store, wish(FAVORITES), at(NOW))

    expect(lost).toBe(1)
    if (!written.ok) throw new Error(written.problem)
    expect(written.entry.place).toBe(1)
    expect(written.entries).toHaveLength(1)
    expect((await readCandidateList(inner)).entries).toEqual(written.entries)
  })

  it("tells its own write as written when the answer was lost and another writer came after it", async () => {
    const inner = await keptStore()
    let lost = 0
    const store: DocumentStore = {
      ...inner,
      async compareAndSwap(name, body, expected) {
        const etag = await inner.compareAndSwap(name, body, expected)
        if (etag === null || lost > 0) return etag
        lost++
        // Before this writer reads again, another one writes, at a later time.
        const other = await writeCandidateDown(
          inner,
          wish(LEARNED_ODDS),
          at(NOW + 5)
        )
        if (!other.ok) throw new Error(other.problem)
        return null
      },
    }
    // Its clock still stands at its first reading, which is now before the newest entry.
    const written = await writeCandidateDown(store, wish(FAVORITES), at(NOW))

    expect(lost).toBe(1)
    if (!written.ok) throw new Error(written.problem)
    expect(written.entry).toMatchObject({ place: 1, ts: NOW })
    expect(written.entries.map(({ place }) => place)).toEqual([1, 2])
    expect((await readCandidateList(inner)).entries).toEqual(written.entries)
  })

  it("gives two places when the writer that read its clock first is stored second", async () => {
    const inner = await keptStore()
    let isFirst = true
    const store: DocumentStore = {
      ...inner,
      async compareAndSwap(name, body, expected) {
        if (isFirst) {
          isFirst = false
          // The other writer read its clock later, and its write arrives first.
          const other = await writeCandidateDown(
            inner,
            wish(LEARNED_ODDS),
            at(NOW + 5)
          )
          if (!other.ok) throw new Error(other.problem)
        }
        return inner.compareAndSwap(name, body, expected)
      },
    }
    const readings = [NOW, NOW + 10]
    const written = await writeCandidateDown(
      store,
      wish(FAVORITES),
      () => readings.shift() ?? NOW + 10
    )

    if (!written.ok) throw new Error(written.problem)
    // Its own entry, and not the one that stands at the place it first asked for.
    expect(written.entry).toMatchObject({ place: 2, ts: NOW + 10 })
    expect(written.entry.bodyHash).not.toBe(written.entries[0]?.bodyHash)
    const { entries, problem } = await readCandidateList(inner)
    expect(problem).toBeNull()
    expect(entries.map(({ ts }) => ts)).toEqual([NOW + 5, NOW + 10])
  })

  it("refuses the same rule on the same series a second time, and names its place", async () => {
    const store = await storeWith(wish(FAVORITES), wish(FAVORITES_PAY_MORE))

    // Later, and so no write of this call that came back.
    const later = await refusal(store, wish(FAVORITES_PAY_MORE))
    expect(later.error).toBe("listed")
    expect(later.problem).toMatch(/place 2\b/)

    // Another call is another writing, even at the very time of the entry and with
    // every word the same: only the call that wrote an entry tells it as written.
    for (const more of [
      {},
      { claim: "It wins more often." },
      { line: 100 },
      { by: { kind: "agent" as const, id: "another" } },
      { by: { kind: "person" as const, id: "shepherd" } },
    ]) {
      const other = await refusal(
        store,
        wish(FAVORITES_PAY_MORE, more),
        NOW + MINUTE
      )
      expect(other.error).toBe("listed")
      expect(other.problem).toMatch(/place 2\b/)
    }
  })

  it("reads every version of the catalog back as a sound list", async () => {
    // A rule whose body changed on its way through JSON would be written down and
    // then freeze the list: it would read as changed for good.
    const store = await keptStore()
    const places: number[] = []
    const kinds = new Set<string>()
    for (const [i, { rule }] of STRATEGY_VERSIONS.entries()) {
      const [series] = seriesOfMarket(rule.market)
      if (series === undefined) continue
      kinds.add(rule.market)
      // On every series that is kept, also where no candidate is judged yet: the way
      // through JSON is the same for every kind of rule.
      const written = await writeCandidateDown(
        store,
        wish(rule, { series: [series] }),
        at(NOW + i * MINUTE),
        (market) => ({
          open: seriesOfMarket(market).map((one) => ({
            series: one,
            minutes: 15,
            hasNights: true,
          })),
          unsaved: [],
        })
      )
      if (written.ok) places.push(written.entry.place)
      else if (candidateRuleProblem(rule) === null)
        expect(written.error).toBe("listed")
      else {
        // The door keeps it out today, and an older list can hold one.
        expect(written.error).toBe("bad_rule")
        const alone = addCandidate([], wish(rule, { series: [series] }), NOW)
        if (!alone.ok) throw new Error(alone.problem)
        const saved = JSON.stringify(alone.entries)
        expect(
          candidateListProblem(JSON.parse(saved) as CandidateEntry[])
        ).toBeNull()
      }
    }

    const { entries, problem } = await readCandidateList(store)
    expect(problem).toBeNull()
    expect(entries.map(({ place }) => place)).toEqual(places)
    expect(places.length).toBeGreaterThan(3)
    expect(kinds.size).toBeGreaterThan(1)
  })

  it("passes every refusal of the list on, and writes nothing", async () => {
    const store = await keptStore()
    expect((await refusal(store, wish("buy low"))).error).toBe("bad_rule")
    expect((await refusal(store, wish(FAVORITES, { line: 0.5 }))).error).toBe(
      "bad_line"
    )
    expect((await refusal(store, wish(FAVORITES, { claim: "" }))).error).toBe(
      "bad_claim"
    )
    expect(await stored(store)).toBeNull()
  })

  it("takes no entry before the time of the newest one", async () => {
    const store = await storeWith(wish(FAVORITES))
    const early = await refusal(store, wish(LEARNED_ODDS), NOW - 1)
    expect(early.error).toBe("bad_time")
    expect(early.problem).toMatch(/Try again in a minute/)

    const none = await refusal(store, wish(LEARNED_ODDS), Number.NaN)
    expect(none.error).toBe("bad_time")
    expect(none.problem).toMatch(/no usable time/)
  })

  it("leaves a document that cannot be read as it is, and gives no place", async () => {
    const store = await keptStore()
    await store.write(NAME, '{"entries":"lost"}')
    const answer = await refusal(store, wish(FAVORITES))

    expect(answer.error).toBe("damaged_list")
    expect(answer.problem).toMatch(/cannot be read/)
  })

  it("writes nothing to a list that was changed by hand, and names the place", async () => {
    const store = await storeWith(wish(FAVORITES), wish(FAVORITES_PAY_MORE))
    const record = JSON.parse((await stored(store)) ?? "") as {
      entries: { line: number }[]
    }
    record.entries[0]!.line = 50
    await store.write(NAME, JSON.stringify(record))
    const answer = await refusal(store, wish(LEARNED_ODDS))

    expect(answer.error).toBe("damaged_list")
    expect(answer.problem).toMatch(/place 1\b/)
  })

  it("gives no place in a store that forgets at the next start", async () => {
    const store = memoryStore()
    const answer = await refusal(store, wish(FAVORITES))

    expect(answer.error).toBe("no_storage")
    expect(answer.problem).toMatch(/file storage/)
    expect(await stored(store)).toBeNull()
  })

  it("takes only series that have a saved day in this store, with one sentence for whoever asked", async () => {
    const store = blobLike()
    const early = await refusal(store, wish(FAVORITES))
    expect(early).toEqual({
      ok: false,
      error: "bad_series",
      problem: `No day of ${ONE} is saved yet, so nothing could be judged on it. Write this candidate down when the first day is saved.`,
    })
    expect(await wouldWriteCandidateDown(store, wish(FAVORITES), NOW)).toEqual(
      early
    )

    await saveFirstDays(store)
    expect(await wouldWriteCandidateDown(store, wish(FAVORITES), NOW)).toEqual(
      await writeCandidateDown(store, wish(FAVORITES), at(NOW))
    )
    expect((await readCandidateList(store)).entries).toHaveLength(1)
  })

  it("asks the door once, also when another writer came first", async () => {
    const inner = await keptStore()
    let isFirst = true
    const store: DocumentStore = {
      ...inner,
      async compareAndSwap(name, body, expected) {
        if (isFirst) {
          isFirst = false
          const other = await writeCandidateDown(
            inner,
            wish(LEARNED_ODDS),
            at(NOW)
          )
          if (!other.ok) throw new Error(other.problem)
        }
        return inner.compareAndSwap(name, body, expected)
      },
    }
    let calls = 0
    const written = await writeCandidateDown(
      store,
      wish(FAVORITES),
      at(NOW),
      (market) => {
        calls += 1
        return candidateSeriesOf(market, () => true)
      }
    )

    expect(written.ok ? written.entry.place : written.problem).toBe(2)
    expect(calls).toBe(1)
  })

  it("takes a candidate for Bitcoin's 15-minute series, with the place and the time of now", async () => {
    // From when on it counts follows from the series: `entryCountsFrom`.
    const store = await storeWith(
      wish(FAVORITES, { series: [BITCOIN] }),
      wish(FAVORITES)
    )
    const { entries, problem } = await readCandidateList(store)
    expect(problem).toBeNull()
    expect(
      entries.map(({ place, ts, series }) => ({ place, ts, series }))
    ).toEqual([
      { place: 1, ts: NOW, series: [BITCOIN] },
      { place: 2, ts: NOW + MINUTE, series: [ONE] },
    ])
  })

  it("keeps a claim as it was typed, whatever it is written in", async () => {
    const claim = 'It "wins" more often.\nSie gewinnt öfter: 70¢ → 74%. 勝つ 🙂'
    const store = await storeWith(wish(FAVORITES, { claim }))
    const { entries, problem } = await readCandidateList(store)
    expect(problem).toBeNull()
    expect(entries[0]?.claim).toBe(claim)
  })
})

describe("wouldWriteCandidateDown", () => {
  it("answers as the write would, and writes nothing", async () => {
    const empty = await keptStore()
    const first = await wouldWriteCandidateDown(empty, wish(FAVORITES), NOW)
    expect(first).toEqual(
      await writeCandidateDown(await keptStore(), wish(FAVORITES), at(NOW))
    )
    expect(await stored(empty)).toBeNull()

    const store = await storeWith(wish(FAVORITES))
    const before = await stored(store)
    const next = await wouldWriteCandidateDown(
      store,
      wish(LEARNED_ODDS),
      NOW + MINUTE
    )
    expect(next.ok ? next.entry.place : next.problem).toBe(2)
    expect(await stored(store)).toBe(before)
  })

  it("refuses what the write would refuse, in the same words", async () => {
    const store = await storeWith(wish(FAVORITES))
    const cases: [string, DocumentStore, CandidateWish][] = [
      ["listed", store, wish(FAVORITES)],
      ["bad_series", store, wish(LEARNED_ODDS, { series: ["no-such-series"] })],
      ["bad_claim", store, wish(LEARNED_ODDS, { claim: " " })],
      // What the store could not hold is refused here too: the write would fail.
      ["bad_claim", store, wish(LEARNED_ODDS, { claim: "It wins.\0More." })],
      [
        "bad_rule",
        store,
        wish({
          ...FAVORITES,
          filters: {
            ...FAVORITES.filters,
            price: { min: 19.999, max: 20.001 },
          },
        }),
      ],
      // A saved day has one price a minute, so the judge could never answer it.
      ["bad_rule", store, wish({ ...FAVORITES, exit: { after: 30 } })],
      ["no_storage", memoryStore(), wish(FAVORITES)],
    ]
    for (const [error, into, one] of cases) {
      const would = await wouldWriteCandidateDown(into, one, NOW + MINUTE)
      expect(would, error).toMatchObject({ ok: false, error })
      expect(would, error).toEqual(
        await writeCandidateDown(into, one, at(NOW + MINUTE))
      )
    }

    const damaged = await keptStore()
    await damaged.write(NAME, "{")
    expect(
      await wouldWriteCandidateDown(damaged, wish(FAVORITES), NOW)
    ).toMatchObject({ ok: false, error: "damaged_list" })
  })
})

describe("the stored document", () => {
  it("is the list and nothing else, so that it reads the same in any year", async () => {
    const store = await storeWith(wish(FAVORITES))
    const record = JSON.parse((await stored(store)) ?? "") as {
      entries: Record<string, unknown>[]
    }

    expect(Object.keys(record)).toEqual(["entries"])
    expect(Object.keys(record.entries[0]!).sort()).toEqual(
      [
        "body",
        "bodyHash",
        "by",
        "claim",
        "hash",
        "line",
        "place",
        "series",
        "ts",
      ].sort()
    )
    expect((await candidateListDocument.load(store)).value).toEqual(record)
  })
})

describe("a list as it was stored when the form c1 was new", () => {
  // `fixtures/candidates-c1.txt` is a document as this file wrote it: two entries, one
  // by an agent and one by a person. It never changes. When one of these tests fails,
  // a check has become stricter or an entry is written in another form, and the lists
  // that are stored would read as damaged or go on in a second form. Give that change
  // a form of its own beside "c1" (`HASH_FORM`), and keep this one readable.
  const FIXTURE = readFileSync(
    new URL("./fixtures/candidates-c1.txt", import.meta.url),
    "utf8"
  ).trimEnd()

  it("still reads as a sound list", async () => {
    const store = await keptStore()
    await store.write(NAME, FIXTURE)
    const { entries, problem } = await readCandidateList(store)

    expect(problem).toBeNull()
    expect(entries.map(({ place, by }) => [place, by.kind])).toEqual([
      [1, "agent"],
      [2, "person"],
    ])
    expect(entries[1]?.claim).toContain("勝つ")
  })

  it("is written again byte for byte from what its entries hold", async () => {
    const { entries } = JSON.parse(FIXTURE) as { entries: CandidateEntry[] }
    const store = await keptStore()
    for (const { body, series, line, claim, by, ts } of entries) {
      const read = readBody(body)
      if (!read.ok) throw new Error("A rule of the fixture cannot be read.")
      const rule = toRule(read.body, { kind: "contracts", contracts: 1 })
      const written = await writeCandidateDown(
        store,
        { rule, series, line, claim, by },
        at(ts)
      )
      if (!written.ok) throw new Error(written.problem)
    }
    expect(await stored(store)).toBe(FIXTURE)
  })

  it("takes the next entry after it", async () => {
    const store = await keptStore()
    await store.write(NAME, FIXTURE)
    const written = await writeCandidateDown(
      store,
      wish(FAVORITES_PAY_MORE),
      at(NOW + 60 * MINUTE)
    )
    expect(written.ok ? written.entry.place : written.problem).toBe(3)
    expect((await readCandidateList(store)).problem).toBeNull()
  })
})
