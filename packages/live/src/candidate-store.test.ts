import { FAVORITES, FAVORITES_PAY_MORE } from "@ktrader/core/rules/favorites"
import { LEARNED_ODDS } from "@ktrader/core/rules/learned-odds"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import {
  candidateListProblem,
  type CandidateWish,
} from "@ktrader/core/watch/candidate-list"
import { type DocumentStore, memoryStore } from "@ktrader/db"
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import {
  candidateListDocument,
  readCandidateList,
  wouldWriteCandidateDown,
  writeCandidateDown,
} from "./candidate-store"
import { blobLike } from "./jobs/testing/market"
import { seriesOfMarket } from "./strategies"

const NOW = Date.UTC(2027, 0, 5, 12)
const MINUTE = 60_000
const NAME = "watch/candidates.json"

/** Two series on which a rule for up-or-down contracts is replayed. */
const [ONE, OTHER] = UPDOWN_SERIES.slice(1).map(({ series }) => series) as [
  string,
  string,
]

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

/** What the document holds, byte for byte. Null while there is none. */
const stored = async (store: DocumentStore): Promise<string | null> => {
  const found = await store.read(NAME)
  return found && new TextDecoder().decode(found.body)
}

/** A store with these wishes written down, a minute apart. Fails the test when one is refused. */
async function storeWith(...wishes: CandidateWish[]): Promise<DocumentStore> {
  const store = blobLike()
  for (const [i, one] of wishes.entries()) {
    const written = await writeCandidateDown(store, one, NOW + i * MINUTE)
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
  const written = await writeCandidateDown(store, one, ts)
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
    const store = blobLike()
    const first = await writeCandidateDown(store, wish(FAVORITES), NOW)
    const second = await writeCandidateDown(
      store,
      wish(LEARNED_ODDS, { series: [OTHER, ONE], line: 100 }),
      NOW + MINUTE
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
    const store = blobLike()
    const written = await Promise.all([
      writeCandidateDown(store, wish(FAVORITES), NOW),
      writeCandidateDown(store, wish(FAVORITES_PAY_MORE), NOW),
      writeCandidateDown(store, wish(LEARNED_ODDS), NOW),
    ])

    expect(
      written.map((one) => (one.ok ? one.entry.place : one.problem)).sort()
    ).toEqual([1, 2, 3])
    const { entries, problem } = await readCandidateList(store)
    expect(problem).toBeNull()
    expect(entries).toHaveLength(3)
  })

  it("writes a candidate once when the answer to its write was lost", async () => {
    const inner = blobLike()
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
    const written = await writeCandidateDown(store, wish(FAVORITES), NOW)

    expect(lost).toBe(1)
    if (!written.ok) throw new Error(written.problem)
    expect(written.entry.place).toBe(1)
    expect(written.entries).toHaveLength(1)
    expect((await readCandidateList(inner)).entries).toEqual(written.entries)
  })

  it("refuses the same rule on the same series a second time, and names its place", async () => {
    const store = await storeWith(wish(FAVORITES), wish(FAVORITES_PAY_MORE))

    // Later, and so no write of this call that came back.
    const later = await refusal(store, wish(FAVORITES_PAY_MORE))
    expect(later.error).toBe("listed")
    expect(later.problem).toMatch(/place 2\b/)

    // At the very time of the entry, and with anything else that differs: another
    // writing, which no answer may pass off as its own.
    for (const more of [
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
    const store = blobLike()
    const places: number[] = []
    for (const [i, { rule }] of STRATEGY_VERSIONS.entries()) {
      const [series] = seriesOfMarket(rule.market)
      if (series === undefined) continue
      const written = await writeCandidateDown(
        store,
        wish(rule, { series: [series] }),
        NOW + i * MINUTE
      )
      if (written.ok) places.push(written.entry.place)
      else expect(written.error).toBe("listed")
    }

    const { entries, problem } = await readCandidateList(store)
    expect(problem).toBeNull()
    expect(entries.map(({ place }) => place)).toEqual(places)
    expect(places.length).toBeGreaterThan(3)
  })

  it("passes every refusal of the list on, and writes nothing", async () => {
    const store = blobLike()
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
  })

  it("leaves a document that cannot be read as it is, and gives no place", async () => {
    const store = blobLike()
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

  it("takes only series on which the rule's kind of market is replayed", async () => {
    const followed = seriesOfMarket("updown")
    expect(followed).toContain(ONE)

    const store = blobLike()
    const answer = await refusal(
      store,
      wish(FAVORITES, { series: [ONE, "no-such-series"] })
    )
    expect(answer.error).toBe("bad_series")
    expect(answer.problem).toContain("no-such-series is not among them")
    expect(answer.problem).toContain(followed.join(", "))

    const two = await refusal(
      store,
      wish(FAVORITES, { series: ["no-such-series", "nor-this-one"] })
    )
    expect(two.problem).toContain(
      "no-such-series, nor-this-one are not among them"
    )

    // A kind of market of which no finished markets are kept.
    const none = await writeCandidateDown(store, wish(FAVORITES), NOW, () => [])
    expect(none).toMatchObject({ ok: false, error: "bad_series" })
    expect(none.ok ? "" : none.problem).toMatch(/could never be replayed/)
    expect(await stored(store)).toBeNull()

    // Every series that is followed is taken.
    const all = await writeCandidateDown(
      store,
      wish(FAVORITES, { series: [...followed] }),
      NOW
    )
    expect(all.ok ? all.entry.series : all.problem).toEqual(
      [...followed].sort()
    )
  })
})

describe("wouldWriteCandidateDown", () => {
  it("answers as the write would, and writes nothing", async () => {
    const empty = blobLike()
    const first = await wouldWriteCandidateDown(empty, wish(FAVORITES), NOW)
    expect(first).toEqual(
      await writeCandidateDown(blobLike(), wish(FAVORITES), NOW)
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
      ["no_storage", memoryStore(), wish(FAVORITES)],
    ]
    for (const [error, into, one] of cases) {
      const would = await wouldWriteCandidateDown(into, one, NOW + MINUTE)
      expect(would, error).toMatchObject({ ok: false, error })
      expect(would, error).toEqual(
        await writeCandidateDown(into, one, NOW + MINUTE)
      )
    }

    const damaged = blobLike()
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
