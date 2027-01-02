// The two questions of the variables about what was said of a contract and about its minute bars (`life-rows.sql` and
// `minute-rows.sql` in packages/live/src/variables/lake) on a real ClickHouse, over rows that the SQL of this folder makes
// of the made-up raw lines in made-up-facts there. What comes out is `rows.txt` beside them, which
// packages/live/src/variables/facts-parity.test.ts reads. And what a month of them costs to read.
//
// Run and write anew: as variables.test.mjs says.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { clickhouse } from "./testing.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const variables = join(here, "../../../packages/live/src/variables/lake")
const madeUp = join(variables, "made-up-facts")
const own = (name) => readFileSync(join(here, `${name}.sql`), "utf8")
const run = promisify(execFile)

const DAY = 86_400_000_000_000n
/** 2 January 2030, and the hour in which the made-up contract trades. */
const MIDNIGHT = 1_893_542_400_000_000_000n
const HOUR = 1_893_600_000_000_000_000n
const DAYS = 33
/** Messages about other contracts on each of the days. */
const OTHERS = 40_000

const folder = mkdtempSync(join(tmpdir(), "lake-facts-"))
after(() => rmSync(folder, { recursive: true, force: true }))

async function local(sql, parameters = {}) {
  writeFileSync(join(folder, "all.sql"), sql)
  try {
    const { stdout } = await run(
      clickhouse,
      [
        ...["local", "--path", join(folder, "state")],
        ...["--queries-file", join(folder, "all.sql")],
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

/** A table on the fast disk, sorted as `fastTable` in ../tables.go does it, without its index by time. With the rows of these SELECTs. */
const fast = (name, order, ...selects) => [
  `CREATE TABLE lake.${name} ENGINE = MergeTree PARTITION BY toDate(fromUnixTimestamp64Nano(toInt64(recv_ns)), 'UTC')
     ORDER BY (${order}) SETTINGS max_partitions_to_read = -1 AS ${selects[0]};`,
  ...selects.slice(1).map((select) => `INSERT INTO lake.${name} ${select};`),
]

before(async () => {
  const other = `concat('KX', char(65 + number % 26), 'MADEUP-', toString(number % 5000), '-A')`
  const shift = `toUInt64(intDiv(number, ${OTHERS})) * ${DAY}`
  await local(
    [
      "CREATE DATABASE lake;",
      "CREATE TABLE lake.loaded_fast (src_key String, version String) ENGINE = MergeTree ORDER BY src_key;",
      `CREATE VIEW raw_lines AS SELECT substring(_path, ${madeUp.length + 2}) AS src_key,
         toUInt32(_row_number + 1) AS src_line, extract(_path, 'node=([^/]+)') AS node, line
       FROM file('${madeUp}/{tape,rest}/v1/**/*.tsv', 'LineAsString');`,
      own("frames"),
      `${own("past_frames")};`,
      ...fast(
        "life",
        "ticker, recv_ns",
        `SELECT * FROM (${own("life")}\n)`,
        // A month of other contracts, and this one's first message again as if it had come three weeks before, from
        // another stream, and about another series whose name begins with this one's.
        `SELECT one.* REPLACE (${MIDNIGHT} + ${DAY} - ${shift} - 1 - number AS recv_ns, ${other} AS ticker, NULL AS event_ticker)
         FROM (SELECT * FROM lake.life WHERE src_line = 5) AS one, numbers(${DAYS * OTHERS})`,
        `SELECT * REPLACE (recv_ns - ${21n * DAY} AS recv_ns) FROM lake.life WHERE src_line = 7`,
        `SELECT * REPLACE ('tape/v1/node=a/stream=life-cover/1.tsv' AS src_key) FROM lake.life WHERE src_line = 7`,
        `SELECT * REPLACE ('KXETH15MORE-1' AS ticker) FROM lake.life WHERE src_line = 7`
      ),
      ...fast(
        "notes",
        "stream, recv_ns",
        `SELECT * FROM (${own("notes")}\n)`,
        `SELECT * REPLACE ('books-07' AS stream) FROM lake.notes`
      ),
      ...fast(
        "candles_1m",
        "ticker, ts_ms",
        `SELECT * FROM (${own("past_candles")}\n)`,
        // A bar of this contract from a day before, and one of a contract that had closed by then.
        `SELECT * REPLACE (ts_ms - 86400000 AS ts_ms, end_ts - 86400 AS end_ts) FROM lake.candles_1m WHERE src_line = 1`,
        `SELECT * REPLACE ('KXETH15M-30JAN011200-00' AS ticker) FROM lake.candles_1m WHERE end_ts < ${HOUR / 1_000_000_000n}`
      ),
    ].join("\n")
  )
})

const ask = async (name, parameters, format = "JSONEachRow") =>
  local(
    `${readFileSync(join(variables, `${name}.sql`), "utf8").trim()}\nFORMAT ${format};`,
    { asset: "KXETH15M", ...parameters }
  )
const lines = (text) => text.split("\n").filter(Boolean)
const today = { from_ns: MIDNIGHT, until_ns: MIDNIGHT + DAY }

test("the rows of a contract's life and minutes are what the lake answers", async () => {
  const rows = `${[
    ...lines(await ask("life-rows", today)),
    ...lines(await ask("minute-rows", { ...today, still_ns: MIDNIGHT })),
  ].join("\n")}\n`
  const file = join(madeUp, "rows.txt")
  if (process.env.WRITE === "yes") writeFileSync(file, rows)
  assert.equal(rows, readFileSync(file, "utf8"))
  const said = lines(rows).map((line) => JSON.parse(line))
  assert.deepEqual([...new Set(said.map(({ table }) => table))].toSorted(), [
    ...["candles_1m", "life", "notes"],
  ])
  // The change of an event's fees names no market.
  assert.ok(said.some(({ table, ticker }) => table === "life" && ticker === ""))
  assert.ok(!rows.includes("KXSOL15M"))
})

test("a contract that was listed weeks before is found, and its month costs a block or two of each day", async () => {
  const month = { from_ns: MIDNIGHT - 32n * DAY, until_ns: MIDNIGHT }
  const { data, statistics } = JSON.parse(await ask("life-rows", month, "JSON"))
  assert.equal(data.length, 1)
  // ClickHouse reads blocks of 8,192 rows: one or two of each day, however many other contracts the day has.
  const blocks = statistics.rows_read / 8_192 / DAYS
  assert.ok(blocks > 0 && blocks < 2, `it read ${blocks} blocks of each day`)
})

test("the bars from before come of the contracts alone that are still open", async () => {
  const before = { from_ns: MIDNIGHT - 8n * DAY, until_ns: MIDNIGHT }
  const open = lines(
    await ask("minute-rows", { ...before, still_ns: MIDNIGHT })
  )
  assert.deepEqual(
    open.map((line) => JSON.parse(line).ticker),
    ["KXETH15M-30JAN021215-15"]
  )
  const all = { ...before, still_ns: before.from_ns }
  assert.equal(lines(await ask("minute-rows", all)).length, 2)
})

// The last one: it adds rows.
test("what was filled in from the other recorder is left out", async () => {
  const before = await ask("life-rows", today)
  const filled = `SELECT * REPLACE ('tape/v1/node=b/stream=life/1.tsv' AS src_key, 'b' AS node)
    FROM (SELECT * FROM lake.life WHERE src_line = 7 AND src_key LIKE '%/stream=life/%' AND recv_ns >= ${MIDNIGHT})`
  await local(`INSERT INTO lake.life ${filled};`)
  // Without the mark it is a row as any other, so the next question does leave it out by its mark.
  assert.ok(lines(await ask("life-rows", today)).length > lines(before).length)
  await local(
    "INSERT INTO lake.loaded_fast VALUES ('tape/v1/node=b/stream=life/1.tsv', '1.0.fill-0123');"
  )
  assert.equal(await ask("life-rows", today), before)
})
