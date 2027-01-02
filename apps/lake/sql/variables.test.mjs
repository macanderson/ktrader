// The questions of the variables (packages/live/src/variables/lake/*.sql) on a real ClickHouse, over rows that the
// SQL of this folder makes of made-up raw lines. What comes out is `rows.txt` in packages/live/src/variables/lake/made-up
// and made-up-facts, which the two parity tests there send through the lab and compare with the bot. ../variables_test.go asks a lake that the
// loader filled, and counts which files are opened.
//
// Run: node --test apps/lake/sql/variables.test.mjs, with the ClickHouse of clickhouse-version.txt on the path or
// named in CLICKHOUSE. WRITE=yes writes the rows anew after a change of the raw lines or of the SQL: read the diff.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import {
  globSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { madeUpS3 } from "../door/made-up-s3.mjs"
import { clickhouse } from "./testing.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const variables = join(here, "../../../packages/live/src/variables/lake")
const madeUp = join(variables, "made-up")
const own = (name) => readFileSync(join(here, `${name}.sql`), "utf8")
const question = (name) =>
  readFileSync(join(variables, `${name}.sql`), "utf8").trim()

const run = promisify(execFile)
/** Which tables the lines of a stream go to, and the file here with their SQL. */
const TABLES = {
  "books-07": ["book_full", "book_changes", "notes"],
  trades: ["trades", "notes"],
  index: ["index_1s", "notes"],
}

/** A lake that holds the raw lines of `madeUp`, in a made-up bucket and with the loader's names. Gives what asks it. */
async function openLake() {
  const folder = mkdtempSync(join(tmpdir(), "lake-variables-"))
  const s3 = await madeUpS3(join(folder, "s3"))
  const local = async (sql, parameters = {}) => {
    writeFileSync(join(folder, "all.sql"), sql)
    try {
      const { stdout } = await run(
        clickhouse,
        [
          ...["local", "--path", join(folder, "state")],
          ...["--queries-file", join(folder, "all.sql")],
          // What `lake ask` is given, and nothing about how numbers are written.
          ...Object.entries(parameters).map(
            ([key, value]) => `--param_${key}=${value}`
          ),
        ],
        { maxBuffer: 1 << 28 }
      )
      return stdout
    } catch (error) {
      throw new Error(`ClickHouse failed:\n${error.stderr || error.message}`)
    }
  }
  const s3At = (table, object) =>
    `'${s3.address}/lake/v1/${table}/${object}', 'k', 's', 'Parquet'`
  const names = [...new Set(Object.values(TABLES).flat())]
  const streams = globSync("tape/v1/**/*.tsv", { cwd: madeUp }).map((key) => {
    const [, folder, stream, ns] =
      /node=a\/(.+)\/stream=([^/]+)\/(\d+)\.tsv$/.exec(key)
    return { key, folder, stream, ns }
  })
  const keep = ({ key, folder, stream, ns }, node) =>
    TABLES[stream].map(
      (table) =>
        `INSERT INTO FUNCTION s3(${s3At(table, `${folder}/${stream}.${node}.${ns}.parquet`)})
         SELECT * FROM rows_${table} WHERE src_key = '${key.replace("node=a", `node=${node}`)}';`
    )
  await local(
    [
      `CREATE VIEW raw_lines AS SELECT substring(_path, ${madeUp.length + 2}) AS src_key,
         toUInt32(_row_number + 1) AS src_line, extract(_path, 'node=([^/]+)') AS node, line
       FROM file('${madeUp}/tape/v1/**/*.tsv', 'LineAsString');`,
      own("frames"),
      ...names.map(
        (table) =>
          `CREATE TABLE rows_${table} ENGINE = Memory AS SELECT * FROM (${own(table)}\n);`
      ),
      // Both nodes hear every trade, and the other one hears it a moment later.
      `INSERT INTO rows_trades SELECT * REPLACE ('b' AS node, recv_ns + 2000000 AS recv_ns,
         replaceOne(src_key, 'node=a', 'node=b') AS src_key) FROM rows_trades WHERE src_line % 3 = 0;`,
      ...streams.flatMap((file) => keep(file, "a")),
      ...streams
        .filter(({ stream }) => stream === "trades")
        .flatMap((file) => keep(file, "b")),
      // One that the walk through the past fetched later. Nobody heard it.
      `INSERT INTO FUNCTION s3(${s3At("trades", `${streams[0].folder}/past-trades.past.1.parquet`)})
         SELECT * REPLACE ('rest' AS node, 'past-1' AS trade_id, 'rest/v1/past.tsv' AS src_key) FROM rows_trades LIMIT 1;`,
    ].join("\n")
  )
  const tables = [
    "CREATE DATABASE IF NOT EXISTS lake;",
    ...names.map(
      (table) =>
        `CREATE TABLE IF NOT EXISTS lake.${table}_older ENGINE = S3(${s3At(table, "**.parquet")});`
    ),
    `CREATE TABLE IF NOT EXISTS lake.loaded_fast ENGINE = MergeTree ORDER BY src_key AS SELECT * FROM values('src_key String, version String', ${[
      ...streams.map(({ key }) => key),
      ...streams.map(({ key }) => key.replace("node=a", "node=b")),
    ].map((key) => `('${key}', '1.0')`)});`,
  ].join("\n")
  return {
    ask: (name, parameters, before = "") =>
      local(
        `${tables}\n${before}\n${question(name)}\nFORMAT JSONEachRow;`,
        parameters
      ),
    close() {
      s3.stop()
      rmSync(folder, { recursive: true, force: true })
    },
  }
}

const day = { from_ns: "1893542400000000000", until_ns: "1893628800000000000" }
let lake
before(async () => void (lake = await openLake()))
after(() => lake?.close())

/** The two questions are two runs of the job. Here they are one file, in the order of arrival. */
const answers = async () =>
  [
    await lake.ask("market-rows", { asset: "KXTEST15M", ...day }),
    await lake.ask("index-rows", { asset: "TESTI", ...day }),
  ]
    .flatMap((answer) => answer.split("\n").filter(Boolean))
    .toSorted((a, b) => {
      const [one, other] = [a, b].map((line) =>
        BigInt(/"recv_ns":(\d+)/.exec(line)[1])
      )
      return one < other ? -1 : one > other ? 1 : 0
    })

test("the rows that the variables are made of are what the lake answers", async () => {
  const rows = `${(await answers()).join("\n")}\n`
  const file = join(madeUp, "rows.txt")
  if (process.env.WRITE === "yes") writeFileSync(file, rows)
  assert.equal(rows, readFileSync(file, "utf8"))
  const tables = new Set(
    rows
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line).table)
  )
  assert.deepEqual([...tables].toSorted(), [
    "book_changes",
    "book_full",
    "index_1s",
    "notes",
    "trades",
  ])
  assert.ok(!rows.includes("past-1"))
})

test("another series and another hour are not in them", async () => {
  assert.deepEqual(
    (await lake.ask("market-rows", { asset: "KXTEST", ...day }))
      .split("\n")
      .filter(Boolean)
      .filter((line) => JSON.parse(line).table !== "notes"),
    []
  )
  assert.equal(
    await lake.ask("index-rows", {
      asset: "TESTI",
      ...day,
      until_ns: day.from_ns,
    }),
    ""
  )
})

// The last one: it changes the list of files.
test("what was filled in from the other recorder is left out, and trades stay", async () => {
  const rows = await lake.ask(
    "market-rows",
    { asset: "KXTEST15M", ...day },
    "ALTER TABLE lake.loaded_fast UPDATE version = '1.0.fill-0123' WHERE position(src_key, 'stream=books-') > 0 SETTINGS mutations_sync = 1;"
  )
  const tables = new Set(
    rows
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line).table)
  )
  assert.ok(!tables.has("book_full") && !tables.has("book_changes"))
  assert.ok(tables.has("trades"))
})
