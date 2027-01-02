import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { DAY_MS } from "@ktrader/core/variables/past"
import { createRegistry } from "@ktrader/core/variables/registry"
import {
  madeUpMarket,
  NOON,
  TEST_SETTINGS,
} from "@ktrader/core/variables/testing"
import { memoryStore } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { lakeAt } from "./ask-lake"
import type { LakeRow } from "./lake-events"
import { linesOf, rowsOf } from "./made-up-hour"
import { keepTallies } from "./nightly"
import type { Kept, Lake } from "./nightly"
import { fillSecondTable } from "./second-table"
import {
  nameOfDay,
  readTallies,
  tallyDocument,
  tallyProblems,
  tallySettings,
  tallyStatus,
} from "./tallies"
import type { TalliedAsset } from "./tallies"

const registry = createRegistry(TEST_SETTINGS)
const FIRST = Math.floor(NOON / DAY_MS) - 2
const [one, two, three] = [0, 1, 2].map((n) => nameOfDay(FIRST + n))
/** Two minutes of the first day, of the midnight after it and of the second day. */
const rows = rowsOf(
  [
    FIRST * DAY_MS + DAY_MS / 2,
    (FIRST + 1) * DAY_MS - 60_000,
    (FIRST + 1) * DAY_MS + DAY_MS / 2,
  ].flatMap((from, i) =>
    linesOf(madeUpMarket({ seed: 50 + i, from, seconds: 120 }), from)
  )
  // A series whose name leaves open what it is about counts as sealed, so the made-up one is given another name.
).map((row): LakeRow => ({
  ...row,
  ...(row.table !== "index_1s" && {
    ticker: String(row.ticker).replace("KXTEST15M", "KXETH15M"),
  }),
}))
const market: TalliedAsset = {
  ...{ asset: "KXETH15M", of: "market", since: one ?? "", skip: [] },
}
const index: TalliedAsset = { ...market, asset: "TESTI", of: "index" }

/** The made-up rows as the lake would give them, and what it was asked. */
function madeUpLake(
  changes: { login?: string; hidden?: (asked: number) => number } = {}
) {
  const asked: string[] = []
  let checks = 0
  const lake: Lake = {
    check() {
      checks += 1
      return Promise.resolve({
        login: changes.login ?? "judge",
        hidden: changes.hidden?.(checks) ?? 0,
      })
    },
    async *rows({ asset, of }, from, until) {
      await Promise.resolve()
      asked.push(asset)
      for (const row of rows) {
        const ms = Number(String(row.recv_ns).slice(0, -6))
        const isOwn =
          row.table === "index_1s" ? of === "index" : of === "market"
        if (isOwn && ms >= from && ms < until) yield row
      }
    },
  }
  return { lake, asked }
}

async function setUp({
  assets = [market, index],
  counted = { [one ?? ""]: "verified", [two ?? ""]: "verified" },
}: {
  assets?: TalliedAsset[]
  counted?: Record<string, string>
} = {}): Promise<DocumentStore> {
  const store = memoryStore()
  await tallySettings.save(store, {
    variables: TEST_SETTINGS,
    assets,
    changedTs: 1,
  })
  await store.write(
    "lake/health.json",
    JSON.stringify({
      ...{ version: 1, at: "", first: one, loaded: [] },
      health: { ok: true, problems: [], behindMinutes: 0 },
      counted: Object.entries(counted).map(([day, state]) => ({
        ...{ day, at: "", state },
      })),
    })
  )
  return store
}
/** In the morning after the second day. */
const MORNING = (FIRST + 2) * DAY_MS + 5 * 3_600_000
const keep = (store: DocumentStore, lake: Lake, now = MORNING, most = 9) =>
  keepTallies({ store, lake }, { now, most }) as Promise<Kept>

describe("the nightly job", () => {
  it("keeps every finished day of every asset, the same as one run over all days", async () => {
    const store = await setUp()
    const { lake } = madeUpLake()
    expect(await keep(store, lake)).toEqual({
      made: [
        ...[`KXETH15M ${one}`, `KXETH15M ${two}`],
        ...[`TESTI ${one}`, `TESTI ${two}`],
      ],
      problems: [],
    })
    const all = await fillSecondTable(rows, {
      registry,
      from: FIRST * DAY_MS,
      until: (FIRST + 2) * DAY_MS,
      tallies: [],
    })
    for (const asset of [market, index]) {
      const { tallies, missing } = await readTallies(
        ...([store, registry, asset, MORNING + DAY_MS] as const)
      )
      expect(tallies).toEqual(
        all.tallies
          .filter((tally) => tally.asset === asset.asset)
          .toSorted((a, b) => a.day - b.day)
      )
      expect(tallies).toHaveLength(2)
      // The third day is over by then, and nobody has made it.
      expect(missing).toEqual([three])
    }
    expect(await tallyProblems(store, MORNING)).toEqual([])
  })

  it("reads nothing again that it has, and goes on where the last run stopped", async () => {
    const store = await setUp()
    const { lake, asked } = madeUpLake()
    expect((await keep(store, lake, MORNING, 1)).made).toEqual([
      `KXETH15M ${one}`,
      `TESTI ${one}`,
    ])
    expect((await keep(store, lake, MORNING, 1)).made).toEqual([
      `KXETH15M ${two}`,
      `TESTI ${two}`,
    ])
    asked.length = 0
    expect(await keep(store, lake)).toEqual({ made: [], problems: [] })
    expect(asked).toEqual([])
  })

  it("waits for the count of a day, and says so once that is two days late", async () => {
    const store = await setUp({ counted: { [one ?? ""]: "verified" } })
    const { lake } = madeUpLake()
    expect(await keep(store, lake)).toEqual({
      made: [`KXETH15M ${one}`, `TESTI ${one}`],
      problems: [],
    })
    const { problems } = await keep(store, lake, MORNING + 2 * DAY_MS)
    expect(problems).toHaveLength(2)
    expect(problems[0]).toContain("nobody has counted")
    // The health check says the same.
    expect(await tallyProblems(store, MORNING + 2 * DAY_MS)).toEqual(problems)
  })

  it.each([
    ["differs from its raw files", {}, { [one ?? ""]: "differs" }, "raw files"],
    ["is asked as an author", { login: "author" }, undefined, "as author"],
    ["hides a file", { hidden: () => 1 }, undefined, "are hidden"],
    [
      "hides a file meanwhile",
      { hidden: (asked: number) => asked - 1 },
      undefined,
      "are hidden",
    ],
  ])("saves nothing when the lake %s", async (_, changes, counted, why) => {
    const store = await setUp({ assets: [market], ...(counted && { counted }) })
    const { made, problems } = await keep(store, madeUpLake(changes).lake)
    expect(made).toEqual([])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(why)
    expect((await store.list("variables/tallies/", null)).documents).toEqual([])
  })

  it("takes a day without a row for a fault, unless the settings leave it out", async () => {
    const assets = [{ ...market, asset: "KXSOL15M" }, index]
    const empty: Lake = {
      ...madeUpLake().lake,
      async *rows(asset, from, until) {
        if (asset.of === "index")
          yield* madeUpLake().lake.rows(asset, from, until)
      },
    }
    const { made, problems } = await keep(await setUp({ assets }), empty)
    expect(problems).toEqual([expect.stringContaining("has no row of it")])
    // The other asset goes on.
    expect(made).toEqual([`TESTI ${one}`, `TESTI ${two}`])
    const skip = [one ?? "", two ?? ""]
    const left = assets.map((asset) => ({ ...asset, skip }))
    const store = await setUp({ assets: left })
    expect(await keep(store, empty)).toEqual({ made: [], problems: [] })
    expect(
      (await readTallies(store, registry, left[0] ?? market, MORNING)).missing
    ).toEqual([])
  })

  it("never asks for markets that are sealed for agents", async () => {
    // Nobody has looked up what this one is about.
    const sealed = { ...market, asset: "KXTEST15M" }
    const { lake, asked } = madeUpLake()
    const { problems } = await keep(await setUp({ assets: [sealed] }), lake)
    expect(problems).toEqual([expect.stringContaining("are sealed")])
    expect(asked).toEqual([])
  })

  it("does nothing until it is switched on, and says when its settings are damaged", async () => {
    const store = memoryStore()
    const { lake } = madeUpLake()
    expect(await keep(store, lake)).toBe("off")
    expect(await tallyProblems(store, MORNING)).toEqual([])
    await store.write("variables/settings.json", "{}")
    await expect(keep(store, lake)).rejects.toThrow("cannot be read")
    expect(await tallyProblems(store, MORNING)).toHaveLength(1)
  })

  it("is missed by the health check when it stops", async () => {
    const store = await setUp()
    await tallyStatus.save(store, { ts: MORNING, problems: [] })
    expect(await tallyProblems(store, MORNING + DAY_MS)).toEqual([])
    expect(await tallyProblems(store, MORNING + 2 * DAY_MS)).toEqual([
      expect.stringContaining("have not been kept since"),
    ])
  })

  it("keeps the past of a bot whose variables are older", async () => {
    const store = await setUp({ assets: [index] })
    const { lake } = madeUpLake()
    await keep(store, lake)
    const other = { ...TEST_SETTINGS, pastDays: 5 }
    await tallySettings.save(store, {
      ...{ variables: other, assets: [index], changedTs: 1 },
    })
    expect((await keep(store, lake)).made).toHaveLength(2)
    for (const some of [registry, createRegistry(other)])
      expect(
        (await tallyDocument(some, "TESTI", FIRST).load(store)).value?.registry
      ).toBe(some.id)
  })
})

describe("the lake as the job asks it", () => {
  /** A stand-in for `apps/lake/ask/lake` that writes down what it was asked. */
  function command(body: string) {
    const folder = mkdtempSync(join(tmpdir(), "ask-lake-"))
    const path = join(folder, "lake")
    writeFileSync(
      path,
      `#!/bin/bash\nsql=$(cat)\nprintf '%s\\n' "$*" >> "${folder}/asked"\n${body}\n`
    )
    chmodSync(path, 0o755)
    return {
      lake: lakeAt(path),
      asked: () =>
        readFileSync(join(folder, "asked"), "utf8").trimEnd().split("\n"),
    }
  }
  const all = async (lake: Lake, from: number, until: number) => {
    const found = []
    for await (const row of lake.rows(index, from, until)) found.push(row)
    return found
  }

  it("is asked in slices that leave no moment out", async () => {
    const { lake, asked } = command(
      `grep -q lake.index_1s <<< "$sql" && printf '{"table":"index_1s","recv_ns":1893456000000000001}\\n{"table":"index_1s","recv_ns":2}\\n'`
    )
    const from = 1_893_456_000_000
    expect(await all(lake, from, from + 25 * 60_000)).toHaveLength(6)
    expect(
      asked().map((line) =>
        [...line.matchAll(/--param_(?:from|until)_ns=(\d+)/g)].map(
          ([, ns]) => (Number(ns) / 1e6 - from) / 60_000
        )
      )
    ).toEqual([
      [0, 10],
      [10, 20],
      [20, 25],
    ])
    expect(asked()[0]).toContain("--param_asset=TESTI")
  })

  it("is asked again after a session that broke, and not after a refusal", async () => {
    const broken = command(`echo "no whole answer" >&2; exit 2`)
    await expect(all(broken.lake, 0, 1_000)).rejects.toThrow("no whole answer")
    expect(broken.asked()).toHaveLength(3)
    const refused = command(`echo "ACCESS_DENIED" >&2; exit 1`)
    await expect(all(refused.lake, 0, 1_000)).rejects.toThrow("ACCESS_DENIED")
    expect(refused.asked()).toHaveLength(1)
  })

  it("says who asks and what is hidden", async () => {
    const { lake, asked } = command(`echo '{"login":"judge","hidden":4}'`)
    expect(await lake.check(FIRST)).toEqual({ login: "judge", hidden: 4 })
    expect(asked()[0]).toContain(
      `--param_day=${one} --param_day_before=${nameOfDay(FIRST - 1)}`
    )
  })
})
