// The questions of the variables (packages/live/src/variables/lake/*.sql) on a real ClickHouse, over rows that the
// SQL of this folder makes of made-up raw lines. What comes out is packages/live/src/variables/lake/made-up/rows.jsonl,
// which the parity test there sends through the lab and compares with the bot.
//
// Run: node --test apps/lake/sql/variables.test.mjs, with the ClickHouse of clickhouse-version.txt on the path or
// named in CLICKHOUSE. WRITE=yes writes the rows anew after a change of the raw lines or of the SQL: read the diff.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { clickhouse } from "./testing.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const variables = join(here, "../../../packages/live/src/variables/lake")
const madeUp = join(variables, "made-up")
const own = (name) => readFileSync(join(here, `${name}.sql`), "utf8")
const question = (name) =>
  readFileSync(join(variables, `${name}.sql`), "utf8").trim()

/** The answer of a question to a lake that holds the raw lines of `madeUp`, as the lake sends it. */
function ask(name, parameters) {
  const state = mkdtempSync(join(tmpdir(), "lake-variables-"))
  try {
    // As the loader has it (`convert` in testing.mjs), with the names that a reader asks.
    const views = Object.entries({
      book_full: "book_full",
      book_changes: "book_changes",
      trades: "trades_heard",
      index_1s: "index_1s",
      notes: "notes",
    }).map(
      ([file, view]) =>
        `CREATE TABLE lake.${view} ENGINE = Memory AS SELECT * FROM (${own(file)}\n);`
    )
    writeFileSync(
      join(state, "all.sql"),
      [
        `CREATE VIEW raw_lines AS SELECT substring(_path, ${madeUp.length + 2}) AS src_key,
           toUInt32(_row_number + 1) AS src_line, extract(_path, 'node=([^/]+)') AS node, line
         FROM file('${madeUp}/tape/v1/**/*.tsv', 'LineAsString');`,
        own("frames"),
        "CREATE DATABASE lake;",
        ...views,
        // Both nodes hear every trade, and the other one hears it a moment later.
        `INSERT INTO lake.trades_heard SELECT * REPLACE ('b' AS node, recv_ns + 2000000 AS recv_ns,
           replaceOne(src_key, 'node=a', 'node=b') AS src_key) FROM lake.trades_heard WHERE src_line % 3 = 0;`,
        // One that the walk through the past fetched later. Nobody heard it.
        `INSERT INTO lake.trades_heard SELECT * REPLACE ('rest' AS node, 'past-1' AS trade_id) FROM lake.trades_heard LIMIT 1;`,
        `${question(name)}\nFORMAT JSONEachRow;`,
      ].join("\n")
    )
    return execFileSync(
      clickhouse,
      [
        ...["local", "--path", join(state, "state")],
        ...["--queries-file", join(state, "all.sql")],
        // What `lake ask` is given, and nothing about how numbers are written.
        ...Object.entries(parameters).map(
          ([key, value]) => `--param_${key}=${value}`
        ),
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    )
  } catch (error) {
    throw new Error(`ClickHouse failed:\n${error.stderr || error.message}`)
  } finally {
    rmSync(state, { recursive: true, force: true })
  }
}

const day = { from_ns: "1893542400000000000", until_ns: "1893628800000000000" }

/** The two questions are two runs of the job. Here they are one file, in the order of arrival. */
const answers = () =>
  [
    ask("market-rows", { asset: "KXTEST15M", ...day }),
    ask("index-rows", { asset: "TESTI", ...day }),
  ]
    .flatMap((answer) => answer.split("\n").filter(Boolean))
    .toSorted((a, b) => {
      const [one, other] = [a, b].map((line) =>
        BigInt(/"recv_ns":(\d+)/.exec(line)[1])
      )
      return one < other ? -1 : one > other ? 1 : 0
    })

test("the rows that the variables are made of are what the lake answers", () => {
  const rows = `${answers().join("\n")}\n`
  const file = join(madeUp, "rows.jsonl")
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

test("another series and another hour are not in them", () => {
  assert.deepEqual(
    ask("market-rows", { asset: "KXTEST", ...day })
      .split("\n")
      .filter(Boolean)
      .filter((line) => JSON.parse(line).table !== "notes"),
    []
  )
  assert.equal(
    ask("index-rows", { asset: "TESTI", ...day, until_ns: day.from_ns }),
    ""
  )
})
