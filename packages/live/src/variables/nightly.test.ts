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
import type { VariableSettings } from "@ktrader/core/variables/settings"
import { memoryStore } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { lakeAt } from "./ask-lake"
import type { LakeRow } from "./lake-events"
import type { Lake } from "./lake-rows"
import { linesOf, rowsOf } from "./made-up-hour"
import { keepTallies } from "./nightly"
import type { Kept } from "./nightly"
import { fillSecondTable } from "./second-table"
import {
  folderOf,
  forgetRegistry,
  keepRegistry,
  nameOfDay,
  readTallies,
  tallyProblems,
  tallySettings,
  tallyStatus,
} from "./tallies"
import type { KeptRegistry, TalliedAsset } from "./tallies"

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
  // A short length and no word on whose price counts as sealed, so the made-up series is given another name.
).map((row): LakeRow => ({
  ...row,
  // As `lake/market-rows.sql` gives them: a note names no market.
  ...(row.table !== "index_1s" && {
    ticker:
      typeof row.ticker === "string"
        ? row.ticker.replace("KXTEST15M", "KXETH15M")
        : "",
  }),
}))
const market: TalliedAsset = {
  ...{ asset: "KXETH15M", of: "market", since: one ?? "", skip: [] },
}
const index: TalliedAsset = { ...market, asset: "TESTI", of: "index" }

/** The made-up rows as the lake would give them, and what it was asked. */
function madeUpLake(
  changes: {
    login?: string
    hidden?: (asked: number) => number
    /** From which hour on the lake has every minute bar. Never, when left out. */
    minutesSince?: number
  } = {}
) {
  const asked: string[] = []
  let checks = 0
  const lake: Lake = {
    check(day, minutesFrom) {
      checks += 1
      const since = Math.max(minutesFrom, changes.minutesSince ?? Infinity)
      const until = (day + 1) * DAY_MS
      return Promise.resolve({
        login: changes.login ?? "judge",
        hidden: changes.hidden?.(checks) ?? 0,
        minuteHours: Math.max(0, (until - since) / 3_600_000),
      })
    },
    async *rows({ asset, of }, from, until) {
      await Promise.resolve()
      asked.push(`${asset} ${of}`)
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
  variables = TEST_SETTINGS,
}: {
  variables?: VariableSettings
  assets?: TalliedAsset[]
  counted?: Record<string, string>
} = {}): Promise<DocumentStore> {
  const store = memoryStore()
  await keepRegistry(store, { variables, assets }, 1)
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
  // Much to work out: a busy machine needs longer than the usual five seconds.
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
  }, 60_000)

  it("reads an index beside those that it is measured against, and from its longest span before midnight on", async () => {
    const variables = {
      ...TEST_SETTINGS,
      indexSpansSeconds: [60, 7_200],
      leadingIndexes: ["LEADI"],
    }
    const store = await setUp({ variables })
    const spans: [string, number][] = []
    const both: Lake = {
      ...madeUpLake().lake,
      async *rows({ asset, of }, from, until) {
        spans.push([asset, (FIRST * DAY_MS - from) / 3_600_000])
        for await (const row of madeUpLake().lake.rows(
          { asset, of },
          from,
          until
        ))
          yield of === "index" ? { ...row, index_id: asset } : row
      },
    }
    expect(await keep(store, both, MORNING, 1)).toEqual({
      made: [`KXETH15M ${one}`, `TESTI ${one}`],
      problems: [],
    })
    expect(new Map(spans)).toEqual(
      new Map([
        ["KXETH15M", 1],
        ["TESTI", 2],
        ["LEADI", 2],
      ])
    )
    const { tallies } = await readTallies(
      ...([store, createRegistry(variables), index, MORNING - DAY_MS] as const)
    )
    const hours = Object.values(tallies[0]?.hours ?? {})
    const columns = new Set(hours.flatMap((means) => Object.keys(means)))
    expect(columns).toContain("move_of_leadi_5s_v1")
    expect(columns).toContain("index_swing_60s_v1")
  })

  describe("with a variable of minute bars that has a usual size", () => {
    const variables = {
      ...TEST_SETTINGS,
      ageSeconds: { ...TEST_SETTINGS.ageSeconds, facts: 1, minutes: 10 },
      minuteSpans: [1, 5],
    }
    const evening = FIRST * DAY_MS - 3_600_000

    it.each([
      ["has none", undefined, "0 of the 25 hours"],
      // The first minutes of the day look back over midnight.
      ["lacks the evening before", FIRST * DAY_MS, "24 of the 25 hours"],
    ])("makes nothing while the lake %s", async (_, minutesSince, why) => {
      const store = await setUp({ variables, assets: [market] })
      const { lake, asked } = madeUpLake({ minutesSince })
      const { made, problems } = await keep(store, lake)
      expect(made).toEqual([])
      expect(problems).toEqual([expect.stringContaining(why)])
      expect(problems[0]).toContain(`from ${nameOfDay(FIRST - 1)}T23:00Z on`)
      expect(asked).toEqual([])
    })

    it("asks the same of a day after one that is left out", async () => {
      const assets = [{ ...market, skip: [one ?? ""] }]
      const store = await setUp({ variables, assets })
      const minutesSince = (FIRST + 1) * DAY_MS
      const { made, problems } = await keep(
        store,
        madeUpLake({ minutesSince }).lake
      )
      expect(made).toEqual([])
      expect(problems).toEqual([expect.stringContaining("24 of the 25 hours")])
    })

    it("asks for more than one hour of the evening when a span is longer", async () => {
      const long = { ...variables, minuteSpans: [1, 60] }
      const store = await setUp({ variables: long, assets: [market] })
      const { lake } = madeUpLake({ minutesSince: evening })
      expect((await keep(store, lake)).problems).toEqual([
        expect.stringContaining("25 of the 26 hours"),
      ])
    })

    it("makes the day once all are there", async () => {
      const store = await setUp({ variables, assets: [market, index] })
      const { lake, asked } = madeUpLake({ minutesSince: evening })
      expect((await keep(store, lake, MORNING, 1)).made).toHaveLength(2)
      // The facts are not among them: no size of a tally comes from them.
      expect(asked).toEqual([
        ...["KXETH15M market", "KXETH15M minute", "TESTI index"],
      ])
    })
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

  it.each([
    ["KXTEST15M", "a short length, and not whose price"],
    ["KXMADEUP", "neither a length nor whose price"],
  ])("never asks for %s: its name says %s", async (asset) => {
    const { lake, asked } = madeUpLake()
    const assets = [{ ...market, asset }]
    const { made, problems } = await keep(await setUp({ assets }), lake)
    expect(made).toEqual([])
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

  describe("when the variables change", () => {
    const other = { ...TEST_SETTINGS, barReachSeconds: 601 }
    const four = [0, 1, 2, 3].map((n) => nameOfDay(FIRST + n))
    /** Two days are kept, then somebody adds other variables, and two more days end. The index has a row on each. */
    async function change() {
      const store = await setUp({
        assets: [index],
        counted: Object.fromEntries(four.map((day) => [day, "verified"])),
      })
      const { lake } = madeUpLake()
      const everyDay: Lake = {
        ...lake,
        async *rows(asset, from) {
          for await (const row of lake.rows(asset, 0, Infinity))
            yield { ...row, recv_ns: `${from + 2 * 3_600_000}000000` }
        },
      }
      await keep(store, everyDay)
      await keepRegistry(store, { variables: other, assets: [index] }, 2)
      const later = MORNING + 2 * DAY_MS
      return { store, later, kept: await keep(store, everyDay, later) }
    }
    const missing = async (store: DocumentStore, some = registry) =>
      (await readTallies(store, some, index, (FIRST + 4) * DAY_MS + DAY_MS / 2))
        .missing

    it("goes on with the new days of a bot whose variables are older", async () => {
      const { store, later, kept } = await change()
      const old = ` of the registry ${folderOf(registry)}`
      expect(kept).toEqual({
        made: [
          ...[`TESTI ${four[2]}${old}`, `TESTI ${four[3]}${old}`],
          ...four.map((day) => `TESTI ${day}`),
        ],
        problems: [],
      })
      expect(await missing(store)).toEqual([])
      expect(await missing(store, createRegistry(other))).toEqual([])
      expect(await tallyProblems(store, later)).toEqual([])
    })

    it.each([
      [
        "counts in another way",
        (kept: KeptRegistry) => ({
          ...kept,
          id: kept.id.replace("counts ", "counts not "),
        }),
      ],
      [
        "wants settings that it did not have",
        (kept: KeptRegistry) => ({
          ...kept,
          variables: {} as KeptRegistry["variables"],
        }),
      ],
    ])(
      "says so when the code %s, until nobody reads them",
      async (_, older) => {
        const { store, later } = await change()
        const settings = (await tallySettings.load(store)).value
        const [first, last] = settings?.registries ?? []
        if (!settings || !first || !last) throw new Error("Two are kept.")
        const gone = older(first)
        await tallySettings.save(store, {
          ...settings,
          registries: [gone, last],
        })
        const { lake } = madeUpLake()
        const { problems } = await keep(store, lake, later)
        expect(problems).toEqual([
          expect.stringContaining(`as the registry ${folderOf(gone)} did`),
        ])
        expect(await tallyProblems(store, later)).toEqual(problems)
        await expect(forgetRegistry(store, "none", 3)).rejects.toThrow(
          "is kept"
        )
        const left = await forgetRegistry(store, folderOf(gone), 3)
        expect(left.registries).toEqual([last])
        expect((await keep(store, lake, later)).problems).toEqual([])
      }
    )

    it("adds the same variables once, and changes the assets in place", async () => {
      const { store } = await change()
      const again = { variables: TEST_SETTINGS, assets: [market] }
      const { registries, assets } = await keepRegistry(store, again, 3)
      expect(registries.map(({ id }) => id)).toEqual([
        createRegistry(other).id,
        registry.id,
      ])
      expect(assets).toEqual([market])
    })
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

  it("is asked for days of what is said of contracts, and of the minutes of those still open", async () => {
    const { lake, asked } = command("true")
    const from = FIRST * DAY_MS
    const ask = async (of: "life" | "minute", days: number) => {
      const stillTs = from + 3 * DAY_MS
      const rows = lake.rows(
        { asset: "KXETH15M", of, stillTs },
        from,
        from + days * DAY_MS
      )
      for await (const _ of rows) throw new Error("There are no rows.")
    }
    await ask("life", 33)
    expect(asked()).toHaveLength(17)
    expect(asked()[0]).not.toContain("still_ns")
    await ask("minute", 4)
    expect(asked()).toHaveLength(21)
    expect(asked().at(-1)).toContain(
      `--param_still_ns=${from + 3 * DAY_MS}000000`
    )
  })

  it("says who asks and what is hidden", async () => {
    const { lake, asked } = command(
      `echo '{"login":"judge","hidden":4,"minute_hours":24}'`
    )
    const from = FIRST * DAY_MS - 3_600_000
    expect(await lake.check(FIRST, from)).toEqual({
      ...{ login: "judge", hidden: 4, minuteHours: 24 },
    })
    expect(asked()[0]).toContain(
      `--param_day=${one} --param_day_before=${nameOfDay(FIRST - 1)} --param_minutes_from=${nameOfDay(FIRST - 1)}/hour=23`
    )
  })
})
