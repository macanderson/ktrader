// Proves the conversion of package R4 (Kraken, Bitstamp, Polymarket): every made-up frame of under_testdata/ and
// poly_testdata/ goes through the SQL of the under_* and poly_* files and comes back from its rows, field by field,
// `extra` included. Then the view `both` over made-up tables.
//
// Run: node --test apps/lake/sql/poly_under.test.mjs, with ClickHouse on the path or named in CLICKHOUSE: the version
// that clickhouse-version.txt of this folder names, where the Kalshi files are there. Written with 26.12.
// Parts: 1 run ClickHouse once, 2 JSON without floats, 3 how rows give a frame back, 4 the tests.
//
// Part 3 says a second time on purpose which field of a source is which column. A change of a `.sql` file that
// moves a field fails here until this file agrees.
// Test data: `<n>000.tsv` holds frames as the sources' docs describe them, `<n>300.tsv` strange ones.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const sql = (name) => readFileSync(join(here, name), "utf8")

// The contract: `notes/platform/all-data/SPEC.md` of ktrader-data, "The fixed contract between the lanes".
const COMMON = [
  ["recv_ns", "UInt64"],
  ["node", "String"],
  ["src_key", "String"],
  ["src_line", "UInt32"],
  ["ts_ms", "Int64"],
  ["sent_ms", "Int64"],
  ["extra", "String"],
]
const DECIMAL = "Nullable(Decimal(38, 18))"
const TEXT = "Nullable(String)"
const UNDER = [
  ["exchange", "String"],
  ["pair", "String"],
  ["side", null],
  ["price", DECIMAL],
  ["qty", DECIMAL],
  ["order_id", "Nullable(UInt64)"],
  ["kind", "String"],
  ["stream", "String"],
]
const LEVELS = "Array(Tuple(price Decimal(38, 18), size Decimal(38, 18)))"
// After the common columns. null: any type.
const COLUMNS = {
  under_trades: [
    ...UNDER,
    ["part", "UInt32"],
    ["ts_us", "Int64"],
    ["trade_id", "Nullable(UInt64)"],
    ["order_type", TEXT],
    ["buy_order_id", "Nullable(UInt64)"],
    ["sell_order_id", "Nullable(UInt64)"],
  ],
  under_book: [
    ...UNDER,
    ["part", "UInt32"],
    ["level", "UInt32"],
    ["ts_us", "Int64"],
    ["checksum", "Nullable(UInt64)"],
  ],
  under_orders: [
    ...UNDER,
    ["part", "UInt32"],
    ["ts_us", "Int64"],
    ["qty_traded", DECIMAL],
    ["qty_at_create", DECIMAL],
    ["order_subtype", "Nullable(Int64)"],
    ["is_liquidation", "Nullable(Bool)"],
    ["event_id", TEXT],
    ["pre_event_id", TEXT],
    ["order_source", TEXT],
  ],
  under_notes: [
    ["event", "String"],
    ["stream", "String"],
    ["body", "String"],
  ],
  poly_book_changes: [
    ["condition_id", "String"],
    ["asset_id", "String"],
    ["stream", "String"],
    ["part", "UInt32"],
    ["change", "UInt32"],
    ["side", TEXT],
    ["price", DECIMAL],
    ["size", DECIMAL],
    ["best_bid", DECIMAL],
    ["best_ask", DECIMAL],
    ["hash", TEXT],
    ["epoch", TEXT],
    ["seq", "Nullable(UInt64)"],
  ],
  poly_book_full: [
    ["condition_id", "String"],
    ["asset_id", "String"],
    ["stream", "String"],
    ["part", "UInt32"],
    ["bids", LEVELS],
    ["asks", LEVELS],
    ["hash", TEXT],
    ["epoch", TEXT],
    ["seq", "Nullable(UInt64)"],
    ["tick_size", DECIMAL],
    ["last_trade_price", DECIMAL],
    ["min_order_size", DECIMAL],
    ["neg_risk", "Nullable(Bool)"],
  ],
  poly_trades: [
    ["condition_id", "String"],
    ["asset_id", "String"],
    ["stream", "String"],
    ["part", "UInt32"],
    ["price", DECIMAL],
    ["size", DECIMAL],
    ["side", TEXT],
    ["fee_rate_bps", DECIMAL],
    ["transaction_hash", TEXT],
  ],
  poly_quotes: [
    ["condition_id", "String"],
    ["asset_id", "String"],
    ["stream", "String"],
    ["part", "UInt32"],
    ["best_bid", DECIMAL],
    ["best_ask", DECIMAL],
    ["spread", DECIMAL],
  ],
  poly_life: [
    ["condition_id", "String"],
    ["asset_id", "String"],
    ["stream", "String"],
    ["part", "UInt32"],
    ["event_type", "String"],
    ["market_id", TEXT],
    ["question", TEXT],
    ["slug", TEXT],
    ["asset_ids", "Array(String)"],
    ["outcomes", "Array(String)"],
    ["winning_asset_id", TEXT],
    ["winning_outcome", TEXT],
    ["old_tick_size", DECIMAL],
    ["new_tick_size", DECIMAL],
    ["body", "String"],
  ],
  poly_markets: [
    ["condition_id", "String"],
    ["asset_ids", "Array(String)"],
    ["stream", "String"],
    ["part", "UInt32"],
    ["event_no", "UInt32"],
    ["market_no", "UInt32"],
    ["market_id", TEXT],
    ["question", TEXT],
    ["slug", TEXT],
    ["outcomes", "Array(String)"],
    ["start_date", "Nullable(DateTime64(3, 'UTC'))"],
    ["end_date", "Nullable(DateTime64(3, 'UTC'))"],
    ["active", "Nullable(Bool)"],
    ["closed", "Nullable(Bool)"],
    ["neg_risk", "Nullable(Bool)"],
    ["event_id", TEXT],
    ["event_slug", TEXT],
    ["event_title", TEXT],
    ["tags", "Array(String)"],
    ["next_cursor", TEXT],
    ["event", "String"],
    ["body", "String"],
  ],
  poly_notes: [
    ["event", "String"],
    ["stream", "String"],
    ["body", "String"],
  ],
}
const UNDER_TABLES = [
  "under_trades",
  "under_book",
  "under_orders",
  "under_notes",
]
const POLY_TABLES = Object.keys(COLUMNS).filter((t) => t.startsWith("poly_"))

// Made-up pairs and prices for the view `both`. T0 is 2030-01-01T00:00:00Z, the first second of the testdata.
const T0 = 1893456000
const CONDITION = `0xc0ffee${"0".repeat(57)}1`
const YES = `1${"0".repeat(74)}1`
const NO = `1${"0".repeat(74)}2`
const KALSHI_YES = "KXMADEUP-30JAN01-T50"
const KALSHI_OTHER = "KXMADEUP-30JAN01-T60"

// The table `match` as the contract has it: the common columns, then R3's. R3 writes `kalshi_side` into `extra`
// (apps/tape/match/README.md, "The row"), and its whole list again on every run.
const MATCH_TABLE = `CREATE TABLE \`match\` (recv_ns UInt64, node String, src_key String, src_line UInt32, ts_ms Int64, sent_ms Int64,
  extra String, condition_id String, asset_id String, kalshi_ticker String, kind String, differs String, why String,
  checked_by String, from_ts Int64, to_ts Int64)`

/**
 * Two runs of R3 over one market with two outcomes. The first run's words are older and partly other ones: the
 * pair of YES has no end and is `near` there. The second run's words count.
 */
function matchRows(at) {
  const run = (second, pairs) =>
    pairs.map(
      ([asset, ticker, kind, differs, from, to, extra], i) =>
        `(${at(second, 0)}, 'made-up-node', 'made-up/match/${second}.tsv', ${i + 1}, 0, 0, '${extra}', '${CONDITION}', '${asset}',
          '${ticker}', '${kind}', '${differs}', 'made up', 'rule:made-up', ${from * 1000}, ${to * 1000})`
    )
  const yes = '{"kalshi_side":"yes","family":"made-up","outcome":"Up"}'
  const no = '{"kalshi_side":"no","family":"made-up","outcome":"Down"}'
  return [
    ...run(-600, [
      [YES, KALSHI_YES, "near", "An older word.", T0, 0, yes],
      [NO, KALSHI_YES, "same", "", T0, T0 + 7, no],
      [NO, KALSHI_OTHER, "near", "Made up: another index.", T0 + 1, 0, "{}"],
    ]),
    ...run(-300, [
      [YES, KALSHI_YES, "same", "", T0, T0 + 7, yes],
      [NO, KALSHI_YES, "same", "", T0, T0 + 7, no],
      // No `kalshi_side`: `both` then cannot say which side of the ticker the outcome is.
      [NO, KALSHI_OTHER, "near", "Made up: another index.", T0 + 1, 0, "{}"],
    ]),
  ].join(",\n")
}

// 1 Run ClickHouse once: each stream's frames file, then every table over every file of its testdata.

const clickhouse = process.env.CLICKHOUSE ?? "clickhouse"

function convert() {
  try {
    execFileSync(clickhouse, ["local", "--version"], { encoding: "utf8" })
  } catch (error) {
    throw new Error(
      `ClickHouse does not start as "${clickhouse}": ${error.message}\n` +
        `Get clickhouse-common-static from packages.clickhouse.com/tgz/stable and name its usr/bin/clickhouse in CLICKHOUSE.`
    )
  }
  const work = mkdtempSync(join(tmpdir(), "lake-r4-"))
  const rawLines = (root) =>
    `CREATE OR REPLACE VIEW raw_lines AS SELECT substring(_path, ${root.length + 2}) AS src_key,
       _row_number + 1 AS src_line, 'made-up-node' AS node, line FROM file('${root}/**/*.tsv', 'LineAsString');`
  const fill = (tables) =>
    tables.map(
      (table) =>
        `CREATE TABLE ${table} ENGINE = Memory AS SELECT * FROM (\n${sql(`${table}.sql`)}\n);
         SELECT * FROM ${table} INTO OUTFILE '${work}/${table}.rows' FORMAT JSONEachRow;
         DESCRIBE TABLE ${table} INTO OUTFILE '${work}/${table}.types' FORMAT JSONEachRow;`
    )
  const at = (second, n) =>
    `${BigInt(T0 + second) * 1_000_000_000n + BigInt(n)}`
  const script = [
    rawLines(join(here, "under_testdata")),
    // For the functions `lake_inexact` and `lake_number_kept`.
    sql("frames.sql"),
    sql("under_frames.sql"),
    ...fill(UNDER_TABLES),
    rawLines(join(here, "poly_testdata")),
    sql("poly_frames.sql"),
    ...fill(POLY_TABLES),
    // What `both` needs of the tables of other packages: `quotes` (S1) and `match` (R3), with the contract's columns.
    `CREATE TABLE quotes (recv_ns UInt64, src_line UInt32, ticker String, bid Nullable(Decimal(18, 4)), ask Nullable(Decimal(18, 4)),
       bid_size Nullable(Decimal(18, 2)), ask_size Nullable(Decimal(18, 2))) ENGINE = Memory;
     INSERT INTO quotes VALUES
       (${at(-1, 1)}, 1, '${KALSHI_YES}', 0.4, 0.45, 9, 9),
       (${at(0, 5)}, 1, '${KALSHI_YES}', 0.46, 0.5, 100, 200),
       (${at(0, 9)}, 3, '${KALSHI_YES}', 0.47, 0.5, 150, 200),
       (${at(2, 1)}, 5, '${KALSHI_YES}', 0.47, 0.51, 150, 80),
       (${at(7, 1)}, 7, '${KALSHI_YES}', 0.6, 0.61, 1, 1),
       (${at(1, 1)}, 9, 'KXMADEUP-30JAN01-UNMATCHED', 0.1, 0.2, 1, 1),
       (${at(0, 3)}, 11, '${KALSHI_OTHER}', 0.2, 0.3, 5, 6),
       (${at(3, 1)}, 13, '${KALSHI_OTHER}', 0.21, 0.3, 5, 6);
     ${MATCH_TABLE} ENGINE = Memory;
     INSERT INTO \`match\` VALUES ${matchRows(at)};`,
    sql("poly_both.sql"),
    // Seconds that the testdata does not have.
    // 4: a size is said at the best bid, then the best bid moves on.
    // 5: one frame holds two books of one outcome (part 1, part 2), then the best ask moves away from the size said.
    // 6: one frame holds five changes: sizes at the best prices and at levels behind them, the last one behind.
    //    Then a change that names no best price.
    `INSERT INTO poly_book_changes (recv_ns, src_line, part, change, asset_id, side, price, size, best_bid, best_ask) VALUES
       (${at(4, 1)}, 901, 0, 1, '${YES}', 'BUY', 0.5, 7, 0.5, 0.53),
       (${at(6, 1)}, 907, 0, 1, '${YES}', 'SELL', 0.52, 8, 0.51, 0.52),
       (${at(6, 1)}, 907, 0, 2, '${YES}', 'BUY', 0.51, 5, 0.51, 0.52),
       (${at(6, 1)}, 907, 0, 3, '${YES}', 'BUY', 0.515, 3, 0.515, 0.52),
       (${at(6, 1)}, 907, 0, 4, '${YES}', 'SELL', 0.55, 99, 0.515, 0.52),
       (${at(6, 1)}, 907, 0, 5, '${YES}', 'BUY', 0.4, 77, 0.515, 0.52),
       (${at(6, 2)}, 909, 0, 1, '${YES}', 'BUY', 0.3, 1, NULL, NULL);
     INSERT INTO poly_quotes (recv_ns, src_line, asset_id, best_bid, best_ask) VALUES
       (${at(4, 2)}, 903, '${YES}', 0.51, 0.53),
       (${at(5, 2)}, 905, '${YES}', 0.51, 0.52);
     INSERT INTO poly_book_full (recv_ns, src_line, part, asset_id, bids, asks) VALUES
       (${at(5, 1)}, 904, 1, '${YES}', [(0.5, 1)], [(0.54, 2)]),
       (${at(5, 1)}, 904, 2, '${YES}', [(0.51, 4)], [(0.53, 9)]),
       (${at(3, 1)}, 911, 0, '${NO}', [], [(0.51, 12)]);`,
    `SELECT * FROM both ORDER BY kalshi_ticker, asset_id, second INTO OUTFILE '${work}/both.rows' FORMAT JSONEachRow;
     DESCRIBE TABLE both INTO OUTFILE '${work}/both.types' FORMAT JSONEachRow;
     -- The way to carry a side's last word forward that the head of poly_both.sql gives.
     SELECT second,
         argMaxIf(tuple(poly_bid, poly_ask, poly_bid_size, poly_ask_size), second, poly_recv_ns IS NOT NULL)
             OVER (PARTITION BY kalshi_ticker, asset_id ORDER BY second) AS carried
     FROM both WHERE kalshi_ticker = '${KALSHI_YES}' AND asset_id = '${NO}' ORDER BY second
     INTO OUTFILE '${work}/both_carried.rows' FORMAT JSONEachRow;`,
    // The same view over tables that are sorted as the lake's are, to see what a question reads. 64 markets with 512
    // rows each in every table, 8 rows to a mark: one market's minute is a few marks of 4,096.
    `CREATE DATABASE keyed; USE keyed;
     CREATE TABLE quotes (recv_ns UInt64, src_line UInt32, ticker String, bid Nullable(Decimal(18, 4)), ask Nullable(Decimal(18, 4)),
       bid_size Nullable(Decimal(18, 2)), ask_size Nullable(Decimal(18, 2)))
       ENGINE = MergeTree ORDER BY (ticker, recv_ns) SETTINGS index_granularity = 8;
     CREATE TABLE poly_quotes (recv_ns UInt64, src_line UInt32, part UInt32, asset_id String, best_bid ${DECIMAL}, best_ask ${DECIMAL})
       ENGINE = MergeTree ORDER BY (asset_id, recv_ns) SETTINGS index_granularity = 8;
     CREATE TABLE poly_book_changes (recv_ns UInt64, src_line UInt32, part UInt32, change UInt32, asset_id String, side ${TEXT},
       price ${DECIMAL}, size ${DECIMAL}, best_bid ${DECIMAL}, best_ask ${DECIMAL})
       ENGINE = MergeTree ORDER BY (asset_id, recv_ns) SETTINGS index_granularity = 8;
     CREATE TABLE poly_book_full (recv_ns UInt64, src_line UInt32, part UInt32, asset_id String, bids ${LEVELS}, asks ${LEVELS})
       ENGINE = MergeTree ORDER BY (asset_id, recv_ns) SETTINGS index_granularity = 8;
     ${MATCH_TABLE} ENGINE = MergeTree ORDER BY (kalshi_ticker, asset_id, recv_ns);
     INSERT INTO quotes SELECT ${T0} * 1000000000 + intDiv(number, 64) * 1000000000 + number, 1, concat('KXMADEUP-', toString(number % 64)), 0.4, 0.5, 1, 1 FROM numbers(32768);
     INSERT INTO poly_quotes SELECT ${T0} * 1000000000 + intDiv(number, 64) * 1000000000 + number, 1, 0, concat('made-up-', toString(number % 64)), 0.4, 0.5 FROM numbers(32768);
     INSERT INTO poly_book_changes SELECT ${T0} * 1000000000 + intDiv(number, 64) * 1000000000 + number, 1, 0, 1, concat('made-up-', toString(number % 64)), 'BUY', 0.4, 5, 0.4, 0.5 FROM numbers(32768);
     INSERT INTO poly_book_full SELECT ${T0} * 1000000000 + intDiv(number, 64) * 1000000000 + number, 1, 0, concat('made-up-', toString(number % 64)), [(0.4, 5)], [(0.5, 5)] FROM numbers(32768);
     INSERT INTO \`match\` SELECT 1, 'made-up-node', 'made-up-key', number + 1, 0, 0, '{"kalshi_side":"yes"}', 'made-up', concat('made-up-', toString(number)),
       concat('KXMADEUP-', toString(number)), 'same', '', '', 'rule:made-up', 0, 0 FROM numbers(64);`,
    sql("poly_both.sql"),
    `SELECT count() AS rows FROM both WHERE kalshi_ticker = 'KXMADEUP-7' AND asset_id = 'made-up-7'
       AND second >= toDateTime(${T0}, 'UTC') AND second < toDateTime(${T0 + 60}, 'UTC')
       INTO OUTFILE '${work}/both_asked.rows' FORMAT JSONEachRow;
     EXPLAIN ESTIMATE SELECT * FROM both WHERE kalshi_ticker = 'KXMADEUP-7' AND asset_id = 'made-up-7'
       AND second >= toDateTime(${T0}, 'UTC') AND second < toDateTime(${T0 + 60}, 'UTC')
       INTO OUTFILE '${work}/both_read.rows' FORMAT JSONEachRow;`,
  ].join("\n")
  writeFileSync(join(work, "run.sql"), script)
  try {
    execFileSync(
      clickhouse,
      [
        "local",
        // Without a path of its own `clickhouse local` keeps views and functions in the home folder between runs.
        "--path",
        join(work, "state"),
        "--output_format_json_quote_decimals=1",
        "--output_format_json_quote_64bit_integers=1",
        "--queries-file",
        join(work, "run.sql"),
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    )
    const read = (name) =>
      readFileSync(join(work, name), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((text) => JSON.parse(text))
    const rows = {}
    const types = {}
    for (const name of ["both_carried", "both_asked", "both_read"])
      rows[name] = read(`${name}.rows`)
    for (const table of [...UNDER_TABLES, ...POLY_TABLES, "both"]) {
      rows[table] = read(`${table}.rows`)
      // ClickHouse describes a tuple on several lines.
      types[table] = read(`${table}.types`).map((c) => [
        c.name,
        c.type.replace(/\s+/g, " ").replace(/\( /g, "("),
      ])
    }
    return { rows, types }
  } catch (error) {
    throw new Error(
      `ClickHouse refused the SQL of this folder:\n${error.stderr ?? error.message}`
    )
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/** Every non-empty line of a testdata folder: its key, its line number from 1, and its text. */
function linesOf(root) {
  const lines = []
  for (const name of readdirSync(join(here, root), { recursive: true })) {
    if (!name.endsWith(".tsv")) continue
    readFileSync(join(here, root, name), "utf8")
      .split("\n")
      .forEach((line, index) => {
        if (line !== "")
          lines.push({
            key: name.split("\\").join("/"),
            n: index + 1,
            line,
            documented: name.endsWith("000000000000.tsv"),
          })
      })
  }
  return lines
}

const { rows, types } = convert()
const underLines = linesOf("under_testdata")
const polyLines = linesOf("poly_testdata")
const where = (line) => `${line.key}:${line.n}`
const frameText = (line) => line.line.slice(line.line.indexOf("\t") + 1)

/** What a `Decimal` column says: a number as text, without the zeros at its end. */
class Dec {
  constructor(text) {
    this.text = text
  }
  toString() {
    return this.text
  }
}
const asDec = (value) =>
  typeof value === "string"
    ? new Dec(value)
    : Array.isArray(value)
      ? value.map(asDec)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).map(([name, v]) => [name, asDec(v)])
          )
        : value

/**
 * The rows of each line, by table: Map("<key>:<n>" -> Map(table -> rows)). The values of `Decimal` columns are
 * `Dec` here, so that `differs` knows which texts of a frame went through a `Decimal`.
 */
function byLine(tables) {
  const found = new Map()
  for (const table of tables) {
    const decimals = types[table]
      .filter(([, type]) => type.includes("Decimal"))
      .map(([name]) => name)
    for (const plainRow of rows[table]) {
      const row = { ...plainRow }
      for (const name of decimals) row[name] = asDec(row[name])
      const at = `${row.src_key}:${row.src_line}`
      if (!found.has(at)) found.set(at, new Map())
      const mine = found.get(at)
      if (!mine.has(table)) mine.set(table, [])
      mine.get(table).push(row)
    }
  }
  return found
}
const underRows = byLine(UNDER_TABLES)
const polyRows = byLine(POLY_TABLES)

// 2 JSON without floats. A number is kept as its digits, so 0.1 and 0.10000000000000001 differ and 50000.0
// equals 50000. A JSON number has no other meaning than its value.

class Num {
  constructor(digits) {
    this.digits = plain(digits)
  }
}

/** A JSON number as plain digits: no exponent, no trailing zeros, no minus before zero. */
function plain(token) {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([-+]?\d+))?$/.exec(token)
  assert.ok(m, `"${token}" is no JSON number`)
  const [, sign, int, frac = "", exp = "0"] = m
  let digits = int + frac
  let point = int.length + Number(exp)
  if (point <= 0) {
    digits = "0".repeat(1 - point) + digits
    point = 1
  }
  if (point > digits.length) digits += "0".repeat(point - digits.length)
  const whole = digits.slice(0, point).replace(/^0+(?=\d)/, "")
  const rest = digits.slice(point).replace(/0+$/, "")
  const zero = /^0*$/.test(whole + rest)
  return (sign && !zero ? "-" : "") + whole + (rest ? `.${rest}` : "")
}

const parse = (text) =>
  JSON.parse(text, (_key, value, context) =>
    typeof value === "number" ? new Num(context.source) : value
  )
const num = (digits) => (digits === null ? null : new Num(String(digits)))
const isObject = (v) =>
  v !== null &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  !(v instanceof Num) &&
  !(v instanceof Dec)

const DECIMAL_TEXT = /^-?\d+\.\d+$/
const withoutZeros = (text) =>
  text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text

/**
 * "" when both are the same JSON, else where they differ. One thing is allowed for: a text of the frame that a
 * `Decimal` column holds (`Dec`) comes back without the zeros at its end, "0.50000000" as "0.5". The number is the
 * same, the text is not in the row (under_frames.sql, part 1). Every other text has to come back letter for letter.
 */
function differs(got, want, path = "frame") {
  if (got instanceof Num || want instanceof Num)
    return got instanceof Num &&
      want instanceof Num &&
      got.digits === want.digits
      ? ""
      : `${path}: ${show(got)} is not ${show(want)}`
  if (got instanceof Dec)
    return typeof want === "string" &&
      (want === got.text ||
        (DECIMAL_TEXT.test(want) && withoutZeros(want) === got.text))
      ? ""
      : `${path}: the decimal ${got.text} is not ${show(want)}`
  if (Array.isArray(got) || Array.isArray(want)) {
    if (
      !Array.isArray(got) ||
      !Array.isArray(want) ||
      got.length !== want.length
    )
      return `${path}: ${show(got)} is not ${show(want)}`
    for (let i = 0; i < got.length; i++) {
      const d = differs(got[i], want[i], `${path}[${i}]`)
      if (d) return d
    }
    return ""
  }
  if (isObject(got) || isObject(want)) {
    if (!isObject(got) || !isObject(want))
      return `${path}: ${show(got)} is not ${show(want)}`
    for (const name of new Set([...Object.keys(got), ...Object.keys(want)])) {
      if (!(name in got)) return `${path}.${name} is missing`
      if (!(name in want)) return `${path}.${name} was not in the frame`
      const d = differs(got[name], want[name], `${path}.${name}`)
      if (d) return d
    }
    return ""
  }
  return got === want ? "" : `${path}: ${show(got)} is not ${show(want)}`
}
const show = (v) =>
  JSON.stringify(v, (_k, x) =>
    x instanceof Num
      ? `number ${x.digits}`
      : x instanceof Dec
        ? `decimal ${x.text}`
        : x
  )

// 3 How rows give a frame back.

/** An object of the fields that columns hold (null: the column holds nothing), then what `extra` kept. */
function fields(columns, kept, at) {
  const object = {}
  for (const [name, value] of Object.entries(columns))
    if (value !== null && value !== undefined) object[name] = value
  for (const [name, value] of Object.entries(kept ?? {})) {
    assert.ok(!(name in object), `${at}: "${name}" is in a column and in extra`)
    object[name] = value
  }
  return object
}

/** `extra` of a row: its own left-over fields, those of the frame around, and what is left of its level. */
function extraOf(row) {
  const { _frame: frame, _level: level, ...own } = parse(row.extra)
  return { own, frame, level }
}

/** A key column: '' means that the frame had no such field. */
const key = (text) => (text === "" ? null : text)
/** A time column: 0 means that the frame had no such field. */
const time = (text) => (text === "0" ? null : text)

function krakenTime(micros) {
  if (micros === "0") return null
  const us = BigInt(micros)
  const upToSeconds = new Date(Number(us / 1_000_000n) * 1000)
    .toISOString()
    .slice(0, 19)
  return `${upToSeconds}.${String(us % 1_000_000n).padStart(6, "0")}Z`
}
const seconds = (micros) =>
  micros === "0" ? null : String(BigInt(micros) / 1_000_000n)
/** `datetime` of an order: the nearest second, half a second up. */
const nearest = (micros) =>
  micros === "0" ? null : seconds(String(BigInt(micros) + 500_000n))
const sorted = (list, ...by) =>
  [...list].sort((a, b) => {
    for (const name of by) if (a[name] !== b[name]) return a[name] - b[name]
    return 0
  })
const sideNumber = (side) =>
  side === null ? null : num(side === "buy" ? 0 : 1)

/** One level of a book out of under_book or under_orders: the columns, or what `_level` kept whole. */
function levelOf(row, columns, at) {
  const { level } = extraOf(row)
  if (level !== undefined && !isObject(level)) return level
  return Array.isArray(columns)
    ? (level ?? columns)
    : fields(columns, level, at)
}

/** Coinbase names the side of the order that waited, the tables that of the order that took it. */
const makerSide = (side) =>
  side === null ? null : side === "buy" ? "sell" : "buy"
/** The time as Coinbase's futures write it: without the zeros at its end. */
const shortTime = (micros) =>
  krakenTime(micros)?.replace(/\.?0*Z$/, "Z") ?? null

/** A frame of Coinbase's futures: its own fields are in `_frame` of its first row, `_event` counts from 2. */
function futureFrame(found, channel, at, columns) {
  const isBook = channel === "l2_data"
  const ordered = isBook
    ? sorted(found, "part", "level")
    : sorted(found, "part")
  let around = {}
  const events = []
  for (const [i, row] of ordered.entries()) {
    const { own, frame = {}, level } = extraOf(row)
    const { _event: no, more, timestamp, sequence_num, ...left } = frame
    assert.deepEqual(left, {}, `${at}: nobody put this back`)
    if (i === 0) around = { timestamp, sequence_num }
    const event = (events[Number(no?.digits ?? 1) - 1] ??= {
      type: row.kind,
      ...(more === undefined ? {} : { more }),
      ...(isBook ? { product_id: row.pair, updates: [] } : { trades: [] }),
    })
    if (isBook && row.level > 0)
      event.updates.push(fields(columns(row), level, at))
    if (!isBook) event.trades.push(fields(columns(row), own, at))
  }
  return { channel, ...around, events }
}

const UNDER_BACK = {
  under_trades(found, at) {
    const first = found[0]
    if (first.exchange === "kraken")
      return fields(
        {
          channel: "trade",
          type: first.kind,
          data: sorted(found, "part").map((row) =>
            fields(
              {
                symbol: key(row.pair),
                side: row.side,
                price: num(row.price),
                qty: num(row.qty),
                ord_type: row.order_type,
                trade_id: num(row.trade_id),
                timestamp: krakenTime(row.ts_us),
              },
              extraOf(row).own,
              at
            )
          ),
        },
        extraOf(first).frame,
        at
      )
    if (first.exchange === "coinbase" && first.part > 0)
      return futureFrame(found, "market_trades", at, (row) => ({
        product_id: key(row.pair),
        trade_id: row.trade_id,
        price: row.price,
        size: row.qty,
        time: shortTime(row.ts_us),
        side: makerSide(row.side)?.toUpperCase() ?? null,
      }))
    if (first.exchange === "coinbase")
      return fields(
        {
          type: first.kind,
          trade_id: num(first.trade_id),
          side: makerSide(first.side),
          size: first.qty,
          price: first.price,
          product_id: key(first.pair),
          time: krakenTime(first.ts_us),
        },
        extraOf(first).own,
        at
      )
    assert.equal(found.length, 1, `${at}: Bitstamp sends one trade a frame`)
    return fields(
      {
        data: fields(
          {
            id: num(first.trade_id),
            timestamp: seconds(first.ts_us),
            microtimestamp: time(first.ts_us),
            amount: num(first.qty),
            amount_str: first.qty,
            price: num(first.price),
            price_str: first.price,
            type: sideNumber(first.side),
            buy_order_id: num(first.buy_order_id),
            sell_order_id: num(first.sell_order_id),
          },
          extraOf(first).own,
          at
        ),
        channel: `live_trades_${first.pair}`,
        event: "trade",
      },
      extraOf(first).frame,
      at
    )
  },
  under_book(found, at) {
    const first = found[0]
    const side = (list, name, level) =>
      sorted(
        list.filter((row) => row.side === name),
        "level"
      ).map(level)
    if (first.exchange === "kraken") {
      const parts = Map.groupBy(sorted(found, "part"), (row) => row.part)
      const level = (row) =>
        levelOf(row, { price: num(row.price), qty: num(row.qty) }, at)
      return fields(
        {
          channel: "book",
          type: first.kind,
          data: [...parts.values()].map((list) =>
            fields(
              {
                symbol: key(list[0].pair),
                bids: side(list, "bid", level),
                asks: side(list, "ask", level),
                checksum: num(list[0].checksum),
                timestamp: krakenTime(list[0].ts_us),
              },
              extraOf(list[0]).own,
              at
            )
          ),
        },
        extraOf(first).frame,
        at
      )
    }
    if (first.exchange === "coinbase" && first.part > 0)
      return futureFrame(found, "l2_data", at, (row) => ({
        side: { bid: "bid", ask: "offer" }[row.side] ?? null,
        event_time: shortTime(row.ts_us),
        price_level: row.price,
        new_quantity: row.qty,
      }))
    const level = (row) => levelOf(row, [row.price, row.qty], at)
    if (first.exchange === "coinbase") {
      const change = (row) =>
        levelOf(
          row,
          [row.side === "bid" ? "buy" : "sell", row.price, row.qty],
          at
        )
      const levels = found.filter((row) => row.level > 0)
      return fields(
        {
          type: first.kind,
          product_id: key(first.pair),
          time: krakenTime(first.ts_us),
          ...(first.kind === "snapshot"
            ? {
                bids: side(levels, "bid", level),
                asks: side(levels, "ask", level),
              }
            : { changes: sorted(levels, "level").map(change) }),
        },
        extraOf(first).own,
        at
      )
    }
    return fields(
      {
        data: fields(
          {
            timestamp: seconds(first.ts_us),
            microtimestamp: time(first.ts_us),
            bids: side(found, "bid", level),
            asks: side(found, "ask", level),
          },
          extraOf(first).own,
          at
        ),
        channel: `diff_order_book_${first.pair}`,
        event: "data",
      },
      extraOf(first).frame,
      at
    )
  },
  under_orders(found, at) {
    const first = found[0]
    if (first.kind === "book") {
      const side = (name) =>
        sorted(
          found.filter((row) => row.side === name),
          "part"
        ).map((row) => levelOf(row, [row.price, row.qty, row.order_id], at))
      return fields(
        {
          type: "tape",
          event: "book",
          pair: key(first.pair),
          book: fields(
            {
              timestamp: seconds(first.ts_us),
              microtimestamp: time(first.ts_us),
              bids: side("buy"),
              asks: side("sell"),
            },
            extraOf(first).own,
            at
          ),
        },
        extraOf(first).frame,
        at
      )
    }
    assert.equal(found.length, 1, `${at}: Bitstamp sends one order a frame`)
    return fields(
      {
        data: fields(
          {
            id: num(first.order_id),
            id_str: first.order_id,
            order_type: sideNumber(first.side),
            order_subtype: num(first.order_subtype),
            datetime: nearest(first.ts_us),
            microtimestamp: time(first.ts_us),
            amount: num(first.qty),
            amount_str: first.qty,
            amount_traded: first.qty_traded,
            amount_at_create: first.qty_at_create,
            price: num(first.price),
            price_str: first.price,
            is_liquidation: first.is_liquidation,
          },
          extraOf(first).own,
          at
        ),
        channel: `live_orders_${first.pair}`,
        event: first.kind,
        event_id: first.event_id,
        pre_event_id: first.pre_event_id,
        order_source: first.order_source,
      },
      extraOf(first).frame,
      at
    )
  },
}

/** One event of Polymarket's socket out of the rows of one table that share a line and a part. */
const POLY_BACK = {
  poly_trades: ([row], at) =>
    fields(
      {
        event_type: "last_trade_price",
        market: key(row.condition_id),
        asset_id: key(row.asset_id),
        price: row.price,
        size: row.size,
        side: row.side,
        fee_rate_bps: row.fee_rate_bps,
        timestamp: time(row.ts_ms),
        transaction_hash: row.transaction_hash,
      },
      extraOf(row).own,
      at
    ),
  poly_quotes: ([row], at) =>
    fields(
      {
        event_type: "best_bid_ask",
        market: key(row.condition_id),
        asset_id: key(row.asset_id),
        best_bid: row.best_bid,
        best_ask: row.best_ask,
        spread: row.spread,
        timestamp: time(row.ts_ms),
      },
      extraOf(row).own,
      at
    ),
  poly_book_full([row], at) {
    const { own } = extraOf(row)
    return fields(
      {
        event_type: "book",
        market: key(row.condition_id),
        asset_id: key(row.asset_id),
        timestamp: time(row.ts_ms),
        // A side in a form that the column cannot hold is in `extra`, and the column is [].
        bids: "bids" in own ? null : row.bids,
        asks: "asks" in own ? null : row.asks,
        hash: row.hash,
        epoch: row.epoch,
        seq: num(row.seq),
        tick_size: row.tick_size,
        last_trade_price: row.last_trade_price,
        min_order_size: row.min_order_size,
        neg_risk: row.neg_risk,
      },
      own,
      at
    )
  },
  poly_book_changes: (found, at) =>
    fields(
      {
        event_type: "price_change",
        market: key(found[0].condition_id),
        timestamp: time(found[0].ts_ms),
        price_changes: sorted(found, "change").map((row) =>
          fields(
            {
              asset_id: key(row.asset_id),
              side: row.side,
              price: row.price,
              size: row.size,
              best_bid: row.best_bid,
              best_ask: row.best_ask,
              hash: row.hash,
              epoch: row.epoch,
              seq: num(row.seq),
            },
            extraOf(row).own,
            at
          )
        ),
      },
      extraOf(found[0]).frame,
      at
    ),
  poly_life: ([row]) => parse(row.body),
  poly_markets(found, at) {
    const eventOf = (list) => {
      const event = parse(list[0].event)
      if (list[0].market_no === 0) return event
      assert.ok(
        !("markets" in event),
        `${at}: markets are in rows and in event`
      )
      return {
        ...event,
        markets: sorted(list, "market_no").map((row) => parse(row.body)),
      }
    }
    const events = [
      ...Map.groupBy(sorted(found, "event_no"), (row) => row.event_no).values(),
    ]
    if (found[0].event_no === 0) return eventOf(found)
    return fields(
      { events: events.map(eventOf), next_cursor: found[0].next_cursor },
      extraOf(found[0]).frame,
      at
    )
  },
  poly_notes: ([row]) => parse(row.body),
}

/** The frame of a line of Kraken or Bitstamp out of its rows. Its notes are compared as text, not here. */
function underFrame(line) {
  const mine = underRows.get(where(line))
  const [[table, found]] = [...mine]
  return UNDER_BACK[table](found, where(line))
}

/** The frame of a line of Polymarket out of its rows: one event, or a list of them in the order of `part`. */
function polyFrame(line) {
  const parts = new Map()
  for (const [table, found] of polyRows.get(where(line)) ?? [])
    for (const row of found) {
      const part =
        table === "poly_notes"
          ? (parse(row.extra).part?.digits ?? "0")
          : String(row.part)
      if (!parts.has(part)) parts.set(part, new Map())
      if (!parts.get(part).has(table)) parts.get(part).set(table, [])
      parts.get(part).get(table).push(row)
    }
  const eventOf = (part) => {
    const tables = parts.get(part)
    assert.ok(tables, `${where(line)}: no table has the event at place ${part}`)
    assert.equal(
      tables.size,
      1,
      `${where(line)}: place ${part} is in ${[...tables.keys()]}`
    )
    const [[table, found]] = [...tables]
    return POLY_BACK[table](found, where(line))
  }
  if (parts.has("0")) {
    assert.equal(
      parts.size,
      1,
      `${where(line)}: a frame of one event has rows with a place in a list`
    )
    return eventOf("0")
  }
  return Array.from({ length: parts.size }, (_, i) => eventOf(String(i + 1)))
}

const notesOf = (found, line) =>
  found
    .get(where(line))
    ?.get(found === underRows ? "under_notes" : "poly_notes")
/** True when the line is one row of `notes` that holds it whole: nothing to build then. */
const isWhole = (found, line) => {
  const notes = notesOf(found, line)
  return notes?.length === 1 && notes[0].extra === "{}"
}
const only = (table, test, what) => {
  const found = rows[table].filter(test)
  assert.equal(
    found.length,
    1,
    `${table}: ${found.length} rows for ${what}, not 1`
  )
  return found[0]
}
const inFile = (stream, strange) => (row) =>
  row.src_key.includes(`stream=${stream}/`) &&
  row.src_key.endsWith(strange ? "300000000000.tsv" : "000000000000.tsv")

// 4 The tests.

test("every table has the common columns first, then its own", () => {
  for (const [table, own] of Object.entries(COLUMNS)) {
    const want = [...COMMON, ...own]
    assert.deepEqual(
      types[table].map(([name]) => name),
      want.map(([name]) => name),
      `${table}.sql: its columns and their order`
    )
    for (const [i, [name, type]] of want.entries())
      if (type !== null)
        assert.equal(types[table][i][1], type, `${table}.${name}`)
  }
})

test("the rows for notes have the columns of the table notes and nothing else", () => {
  // `notes.sql` of the Kalshi files: recv_ns, node, src_key, src_line, ts_ms, sent_ms, extra, event, stream, body.
  for (const table of ["under_notes", "poly_notes"])
    assert.deepEqual(
      types[table],
      [
        ...COMMON,
        ["event", "String"],
        ["stream", "String"],
        ["body", "String"],
      ],
      table
    )
})

test("every line of Kraken, Bitstamp and Coinbase that is not empty is in exactly one table", () => {
  assert.ok(
    underLines.length > 50,
    "the testdata of Kraken and Bitstamp is gone"
  )
  for (const line of underLines) {
    const mine = underRows.get(where(line))
    assert.ok(mine, `${where(line)} is in no table`)
    assert.equal(mine.size, 1, `${where(line)} is in ${[...mine.keys()]}`)
  }
  assert.equal(
    underRows.size,
    underLines.length,
    "a row names a line that the testdata does not have"
  )
  // Real files have an empty line after each frame, and so has the testdata: src_line counts them.
  assert.ok(underLines.every((line) => line.n % 2 === 1))
})

test("every line of Polymarket is in a table, and every event of a list in exactly one", () => {
  assert.ok(polyLines.length > 30, "the testdata of Polymarket is gone")
  for (const line of polyLines) {
    assert.ok(polyRows.get(where(line)), `${where(line)} is in no table`)
    if (!isWhole(polyRows, line)) polyFrame(line)
  }
  assert.equal(
    polyRows.size,
    polyLines.length,
    "a row names a line that the testdata does not have"
  )
})

test("every frame comes back from its rows, field by field, extra included", () => {
  let frames = 0
  for (const [found, lines, frameOf] of [
    [underRows, underLines, underFrame],
    [polyRows, polyLines, polyFrame],
  ])
    for (const line of lines) {
      if (isWhole(found, line)) {
        // The text itself, byte for byte: the whole line when it cannot be read, else the frame.
        const [note] = notesOf(found, line)
        const text =
          note.event === "lake: unreadable" ? line.line : frameText(line)
        assert.equal(note.body, text, where(line))
        continue
      }
      assert.equal(
        differs(frameOf(line), parse(frameText(line))),
        "",
        where(line)
      )
      frames++
    }
  assert.ok(frames >= 45, `only ${frames} frames were built from columns`)
})

test("every kind of event that the sources send has a frame in the testdata, and it is in its table", () => {
  const kinds = (table, of) => new Set(rows[table].map(of))
  const both = (row) => `${row.exchange} ${row.kind}`
  assert.deepEqual([...kinds("under_trades", both)].sort(), [
    "bitstamp trade",
    "coinbase last_match",
    "coinbase match",
    "coinbase snapshot",
    "coinbase update",
    "kraken snapshot",
    "kraken update",
  ])
  assert.deepEqual([...kinds("under_book", both)].sort(), [
    "bitstamp data",
    "coinbase l2update",
    "coinbase snapshot",
    "coinbase update",
    "kraken snapshot",
    "kraken update",
  ])
  assert.deepEqual([...kinds("under_orders", both)].sort(), [
    "bitstamp book",
    "bitstamp order_changed",
    "bitstamp order_created",
    "bitstamp order_deleted",
  ])
  assert.deepEqual([...kinds("poly_life", (row) => row.event_type)].sort(), [
    "market_resolved",
    "new_market",
    "tick_size_change",
  ])
  for (const table of [
    "poly_book_full",
    "poly_book_changes",
    "poly_trades",
    "poly_quotes",
    "poly_markets",
  ])
    assert.ok(
      rows[table].some(
        inFile(table === "poly_markets" ? "poly-events" : "poly-00", false)
      ),
      table
    )
  // A book comes alone and as one of a list.
  assert.deepEqual(
    [...kinds("poly_book_full", (row) => row.part)].sort(),
    [0, 1, 2]
  )
})

test("a frame as the docs describe it leaves extra empty: every field has its column", () => {
  const documented = new Set(
    [...underLines, ...polyLines].filter((line) => line.documented).map(where)
  )
  let checked = 0
  for (const table of [...UNDER_TABLES, ...POLY_TABLES])
    for (const row of rows[table]) {
      if (!documented.has(`${row.src_key}:${row.src_line}`)) continue
      assert.equal(row.extra, "{}", `${table}, ${row.src_key}:${row.src_line}`)
      checked++
    }
  assert.ok(checked >= 60, `only ${checked} rows`)
})

test("Coinbase: the side is the taker's, a change is a level, and only what has no column is in extra", () => {
  const trade = only("under_trades", (row) => row.trade_id === "9002", "9002")
  assert.deepEqual(
    [trade.exchange, trade.pair, trade.side, trade.price, trade.qty],
    ["coinbase", "BTC-USD", "buy", "50001", "0.18"]
  )
  assert.deepEqual(Object.keys(JSON.parse(trade.extra)).sort(), [
    "maker_order_id",
    "sequence",
    "taker_order_id",
  ])
  const future = only("under_trades", (row) => row.trade_id === "502", "502")
  assert.deepEqual(
    [future.pair, future.side, future.part, future.ts_us],
    ["BIP-20DEC30-CDE", "sell", 1, `${T0 + 3}000001`]
  )
  const changes = rows.under_book.filter(
    (row) => row.kind === "l2update" && row.ts_us === `${T0 + 2}050000`
  )
  assert.deepEqual(
    sorted(changes, "level").map((row) => [row.side, row.price, row.qty]),
    [
      ["bid", "50000.1", "0"],
      ["ask", "50001", "0.12"],
      ["bid", "49999", "4"],
    ]
  )
  assert.ok(changes.every((row) => row.extra === "{}"))
  const events = (stream) =>
    rows.under_notes
      .filter((row) => row.stream === stream)
      .map((row) => row.event)
  assert.deepEqual(events("coinbase-BTC"), [
    "connected",
    "subscriptions",
    "heartbeat",
    "lake: inexact number",
    "error",
    "lake: unknown type",
    "lake: unknown type",
  ])
  assert.deepEqual(events("coinbase-BIP-20DEC30-CDE"), [
    "connected",
    "subscriptions",
    "heartbeats",
    "lake: unknown type",
    "lake: unknown type",
  ])
})

test("columns hold what the frame says: a trade of Kraken and one of Bitstamp", () => {
  const kraken = only(
    "under_trades",
    (row) => row.trade_id === "7003",
    "Kraken's trade 7003"
  )
  assert.deepEqual(
    { ...kraken, src_key: "", node: "" },
    {
      recv_ns: `${BigInt(T0 + 1) * 1_000_000_000n + 2n}`,
      node: "",
      src_key: "",
      src_line: 15,
      ts_ms: `${T0 + 1}180`,
      sent_ms: "0",
      extra: "{}",
      exchange: "kraken",
      pair: "BTC/USD",
      side: "buy",
      price: "50000.1",
      qty: "0.00031578",
      order_id: null,
      kind: "update",
      stream: "kraken-BTC",
      part: 1,
      ts_us: `${T0 + 1}180694`,
      trade_id: "7003",
      order_type: "market",
      buy_order_id: null,
      sell_order_id: null,
    }
  )
  assert.equal(kraken.node, "made-up-node")
  assert.ok(
    kraken.src_key.startsWith(
      "live/v1/date=2030-01-01/hour=00/stream=kraken-BTC/"
    )
  )
  const sold = only(
    "under_trades",
    (row) => row.trade_id === "880001",
    "Bitstamp's trade 880001"
  )
  assert.deepEqual(
    [
      sold.exchange,
      sold.pair,
      sold.side,
      sold.price,
      sold.qty,
      sold.kind,
      sold.part,
      sold.ts_us,
      sold.ts_ms,
    ],
    [
      "bitstamp",
      "btcusd",
      "sell",
      "50000.15",
      "0.001",
      "trade",
      0,
      `${T0 + 2}744000`,
      `${T0 + 2}744`,
    ]
  )
  // order_id is the taker's order: the seller's here, the buyer's in the next trade.
  assert.deepEqual(
    [sold.order_id, sold.buy_order_id, sold.sell_order_id],
    ["9000000000000105", "9000000000000104", "9000000000000105"]
  )
  assert.equal(
    only("under_trades", (row) => row.trade_id === "880002", "trade 880002")
      .order_id,
    "9000000000000106"
  )
})

test("columns hold what the frame says: levels of a book, one row each, in the order they came", () => {
  const snapshot = rows.under_book.filter(
    (row) => inFile("kraken-BTC", false)(row) && row.kind === "snapshot"
  )
  assert.deepEqual(
    sorted(snapshot, "level")
      .sort((a, b) => (a.side < b.side ? 1 : a.side > b.side ? -1 : 0))
      .map((row) => [row.side, row.level, row.price, row.qty]),
    [
      ["bid", 1, "50000", "0.43140694"],
      ["bid", 2, "49999.9", "0.0001"],
      ["bid", 3, "49999", "12.5"],
      ["ask", 1, "50000.1", "1.0892598"],
      ["ask", 2, "50000.2", "0.34379033"],
      ["ask", 3, "50001", "3"],
    ]
  )
  assert.ok(
    snapshot.every(
      (row) =>
        row.checksum === "2439117997" &&
        row.pair === "BTC/USD" &&
        row.part === 1 &&
        row.order_id === null
    )
  )
  // A level that is taken away has qty 0, and a frame without a level still has its row.
  const gone = only(
    "under_book",
    (row) =>
      inFile("kraken-BTC", false)(row) &&
      row.price === "50000" &&
      row.kind === "update",
    "the level that left"
  )
  assert.equal(gone.qty, "0")
  const empty = only(
    "under_book",
    (row) => row.checksum === "1",
    "Kraken's update without a level"
  )
  assert.deepEqual(
    [empty.side, empty.level, empty.price, empty.ts_us],
    ["", 0, null, `${T0 + 2}500000`]
  )
  const change = rows.under_book.filter(
    (row) =>
      inFile("bitstamp-BTC", false)(row) && row.ts_us === `${T0 + 2}409502`
  )
  assert.deepEqual(
    change
      .map((row) => [
        row.exchange,
        row.pair,
        row.kind,
        row.side,
        row.level,
        row.price,
        row.qty,
      ])
      .sort(),
    [
      ["bitstamp", "btcusd", "data", "ask", 1, "50000.2", "0"],
      ["bitstamp", "btcusd", "data", "ask", 2, "50000.3", "0.15"],
      ["bitstamp", "btcusd", "data", "bid", 1, "50000.15", "0.00118323"],
      ["bitstamp", "btcusd", "data", "bid", 2, "49999", "0"],
    ]
  )
})

test("columns hold what the frame says: single orders of Bitstamp and its whole book", () => {
  const changed = only(
    "under_orders",
    (row) => row.kind === "order_changed",
    "the changed order"
  )
  assert.deepEqual(
    { ...changed, recv_ns: "", node: "", src_key: "", src_line: 0 },
    {
      recv_ns: "",
      node: "",
      src_key: "",
      src_line: 0,
      ts_ms: `${T0 + 1}300`,
      sent_ms: "0",
      extra: "{}",
      exchange: "bitstamp",
      pair: "btcusd",
      side: "buy",
      price: "50000.15",
      qty: "0.00118323",
      order_id: "9000000000000104",
      kind: "order_changed",
      stream: "bitstamp-BTC",
      part: 0,
      ts_us: `${T0 + 1}300000`,
      qty_traded: "0.001",
      qty_at_create: "0.00218323",
      order_subtype: "5",
      is_liquidation: false,
      event_id: "00000000-0000-4000-8000-000000000003",
      pre_event_id: "00000000-0000-4000-8000-000000000002",
      order_source: "orderbook",
    }
  )
  const left = only(
    "under_orders",
    (row) => row.kind === "order_deleted",
    "the order that left"
  )
  // Its `datetime` is the next second: Bitstamp rounds it.
  assert.deepEqual(
    [left.side, left.ts_us, left.extra],
    ["sell", `${T0 + 1}500000`, "{}"]
  )
  // The recorder from before all-data R1 names no pair beside `book`: pair is '' then.
  const whole = rows.under_orders.filter(
    (row) =>
      inFile("bitstamp-BTC", false)(row) &&
      row.kind === "book" &&
      row.pair === ""
  )
  assert.deepEqual(
    whole
      .map((row) => [
        row.side,
        row.part,
        row.price,
        row.qty,
        row.order_id,
        row.pair,
        row.stream,
        row.ts_us,
      ])
      .sort(),
    [
      [
        "buy",
        1,
        "50000.1",
        "0.25",
        "9000000000000101",
        "",
        "bitstamp-BTC",
        `${T0}450000`,
      ],
      [
        "buy",
        2,
        "50000.1",
        "0.1",
        "9000000000000102",
        "",
        "bitstamp-BTC",
        `${T0}450000`,
      ],
      [
        "buy",
        3,
        "49999",
        "2",
        "9000000000000050",
        "",
        "bitstamp-BTC",
        `${T0}450000`,
      ],
      [
        "sell",
        1,
        "50000.2",
        "0.05",
        "9000000000000103",
        "",
        "bitstamp-BTC",
        `${T0}450000`,
      ],
      [
        "sell",
        2,
        "50010",
        "1.5",
        "9000000000000007",
        "",
        "bitstamp-BTC",
        `${T0}450000`,
      ],
    ]
  )
  // R1's recorder names the pair beside `book`: `{"type":"tape","event":"book","pair":…,"book":…}`.
  assert.deepEqual(
    rows.under_orders
      .filter((row) => row.kind === "book" && row.pair !== "")
      .map((row) => [
        row.pair,
        row.side,
        row.part,
        row.price,
        row.qty,
        row.order_id,
        row.extra,
      ]),
    [
      ["btcusd", "buy", 1, "50000.1", "0.25", "9000000000000101", "{}"],
      ["btcusd", "sell", 1, "50010", "0.5", "9000000000000201", "{}"],
      ["btcusd", "sell", 2, "50011", "1", "9000000000000202", "{}"],
    ]
  )
  // A pair that is no text stays in `extra`, and the column says nothing.
  const numbered = only(
    "under_orders",
    (row) => row.ts_us === `${T0 + 306}250000`,
    "the whole book whose pair is a number"
  )
  assert.deepEqual(
    [numbered.pair, parse(numbered.extra)],
    ["", { _frame: { pair: num(7) } }]
  )
  const none = only(
    "under_orders",
    (row) => row.ts_us === `${T0 + 302}600000`,
    "the whole book without an order"
  )
  assert.deepEqual(
    [none.kind, none.side, none.part, none.price],
    ["book", null, 0, null]
  )
})

test("no digit of a Kraken number goes through a float", () => {
  const trade = only(
    "under_trades",
    (row) => row.trade_id === "7100",
    "the trade with 38 digits"
  )
  assert.equal(trade.price, "12345678901234567890.123456789012345678")
  assert.equal(trade.qty, "0.000000000000000001")
  // Nor when the frame has spaces around its numbers, which JSON allows.
  const spaced = only(
    "under_trades",
    (row) => row.trade_id === "7200",
    "the trade of a frame with spaces"
  )
  assert.deepEqual(
    [spaced.price, spaced.qty, spaced.extra],
    ["50000.123456789012345678", "0.000000000000000002", "{}"]
  )
})

test("a form that a column cannot hold stays whole in extra, and the column is empty", () => {
  const kraken = rows.under_trades.filter(
    (row) => inFile("kraken-BTC", true)(row) && row.src_line === 3
  )
  const [first, second] = sorted(kraken, "part")
  assert.deepEqual(
    [
      first.side,
      first.price,
      first.qty,
      first.order_type,
      first.trade_id,
      first.ts_us,
    ],
    [null, null, null, null, null, "0"]
  )
  assert.equal(
    differs(
      parse(first.extra),
      parse(
        '{"side":null,"price":"50000.1","qty":1e-7,"ord_type":7,"trade_id":"7101","timestamp":"2030-01-01T00:05:00Z"}'
      )
    ),
    ""
  )
  // 19 digits after the point, an id below zero, a day that no month has, a pair without a name.
  assert.deepEqual(
    [second.pair, second.price, second.qty, second.trade_id, second.ts_us],
    ["", null, "-1", null, "0"]
  )
  assert.deepEqual(Object.keys(JSON.parse(second.extra)).sort(), [
    "price",
    "symbol",
    "timestamp",
    "trade_id",
  ])

  // Bitstamp: the float is another number than the text, the seconds another time than the microseconds.
  const bitstamp = only(
    "under_trades",
    (row) => inFile("bitstamp-BTC", true)(row) && row.src_line === 3,
    "the strange trade"
  )
  assert.deepEqual(
    [
      bitstamp.price,
      bitstamp.qty,
      bitstamp.side,
      bitstamp.trade_id,
      bitstamp.ts_us,
      bitstamp.buy_order_id,
      bitstamp.order_id,
    ],
    [null, null, null, null, "0", null, null]
  )
  assert.deepEqual(Object.keys(JSON.parse(bitstamp.extra)).sort(), [
    "amount",
    "amount_str",
    "buy_order_id",
    "id",
    "microtimestamp",
    "price",
    "sell_order_id",
    "timestamp",
    "type",
  ])
  const order = only(
    "under_orders",
    (row) => inFile("bitstamp-BTC", true)(row) && row.kind === "order_created",
    "the strange order"
  )
  assert.deepEqual(
    [
      order.order_id,
      order.side,
      order.qty,
      order.price,
      order.qty_traded,
      order.qty_at_create,
      order.is_liquidation,
      order.event_id,
      order.order_source,
    ],
    [null, null, "0.1", "50000.1", null, null, null, null, "orderbook"]
  )
  assert.equal(differs(parse(order.extra)._frame, parse('{"event_id":5}')), "")

  // Levels: what is left of one is under `_level`, whole when it is no level at all.
  const levels = rows.under_book.filter(
    (row) => inFile("kraken-BTC", true)(row) && row.src_line === 5
  )
  const left = (side, level) =>
    JSON.parse(
      only(
        "under_book",
        (row) =>
          levels.includes(row) && row.side === side && row.level === level,
        `${side} ${level}`
      ).extra
    )._level
  assert.deepEqual(left("bid", 1), { orders: 3 })
  assert.deepEqual(left("bid", 2), 7)
  assert.deepEqual(left("bid", 3), { price: "49999.4" })
  assert.deepEqual(
    left("ask", 1),
    { price: 50000.6, qty: 1 },
    "a name twice in a level: the level stays whole, as JSON reads it"
  )
  assert.deepEqual(left("ask", 3), {})
  assert.ok(
    levels.every(
      (row) =>
        row.checksum === null &&
        JSON.parse(row.extra).checksum === -1 &&
        JSON.parse(row.extra).depth === 10
    )
  )

  // Polymarket: a time that is a number, a level with a third field, a price that is a number.
  const book = only(
    "poly_book_full",
    (row) => inFile("poly-00", true)(row) && row.ts_ms === "0",
    "the strange book"
  )
  assert.deepEqual(
    [book.bids, book.asks, book.hash, book.seq, book.tick_size, book.neg_risk],
    [[], [], null, null, null, null]
  )
  assert.deepEqual(Object.keys(JSON.parse(book.extra)).sort(), [
    "asks",
    "bids",
    "hash",
    "neg_risk",
    "seq",
    "tick_size",
    "timestamp",
  ])
  const quote = only(
    "poly_quotes",
    (row) => inFile("poly-00", true)(row) && row.condition_id === "",
    "the strange quote"
  )
  assert.deepEqual(
    [quote.best_bid, quote.best_ask, quote.spread, quote.ts_ms],
    [null, null, "-0.5", "0"]
  )
})

test("an unknown field survives in extra", () => {
  const extraOfRow = (table, stream, test = () => true) =>
    JSON.parse(
      only(
        table,
        (row) => inFile(stream, true)(row) && test(row),
        `the frame with a new field in ${stream}`
      ).extra
    )
  assert.deepEqual(
    extraOfRow("under_trades", "kraken-BTC", (row) => row.trade_id === "7100"),
    {
      new_in_trade: { a: [1, 2] },
      _frame: { new_in_frame: "x" },
    }
  )
  assert.deepEqual(
    extraOfRow(
      "under_trades",
      "bitstamp-BTC",
      (row) => row.trade_id === "880100"
    ),
    {
      new_in_trade: true,
      _frame: { new_in_frame: [1] },
    }
  )
  assert.deepEqual(
    extraOfRow("poly_book_full", "poly-00", (row) => row.hash === "h"),
    { new_in_book: { a: 1 } }
  )
  assert.deepEqual(
    extraOfRow(
      "poly_book_changes",
      "poly-00",
      (row) => row.ts_ms === "1893456300200"
    ),
    {
      new_in_change: 1,
      _frame: { new_in_event: "x" },
    }
  )
  assert.deepEqual(
    extraOfRow(
      "poly_trades",
      "poly-00",
      (row) => row.ts_ms === "1893456300300"
    ),
    { new_in_trade: null }
  )
  assert.deepEqual(
    extraOfRow(
      "poly_quotes",
      "poly-00",
      (row) => row.ts_ms === "1893456300400"
    ),
    { new_in_quote: [] }
  )
  assert.deepEqual(
    extraOfRow("poly_life", "poly-00", (row) => row.market_id === "990002"),
    { new_in_life: 1 }
  )
  assert.deepEqual(
    extraOfRow("poly_markets", "poly-events", (row) => row.market_no === 2),
    { _frame: { new_in_page: 1, next_cursor: null } }
  )
  const book = rows.under_orders.filter(
    (row) =>
      inFile("bitstamp-BTC", true)(row) && row.ts_us === `${T0 + 302}500000`
  )
  assert.ok(
    book.length === 4 &&
      book.every(
        (row) =>
          JSON.parse(row.extra).sequence === 12 &&
          JSON.parse(row.extra)._frame.new_in_note === 1
      )
  )
})

test("an unknown message type survives in notes, whole", () => {
  const unknown = (table, lines, found) =>
    lines
      .filter((line) =>
        notesOf(found, line)?.some(
          (row) => row.event === "lake: unknown type" && row.extra === "{}"
        )
      )
      .map((line) => {
        assert.equal(notesOf(found, line)[0].body, frameText(line), where(line))
        return JSON.parse(frameText(line))
      })
  const kraken = unknown(
    "under_notes",
    underLines.filter((line) => line.key.includes("kraken")),
    underRows
  )
  // A kind nobody knows, and known kinds in a shape that no row can give back.
  assert.deepEqual(
    kraken.map((frame) => `${frame.channel} ${frame.type}`),
    [
      "book update",
      "trade update",
      "trade update",
      "trade update",
      "trade update",
      "ohlc update",
      "trade correction",
    ]
  )
  const bitstamp = unknown(
    "under_notes",
    underLines.filter((line) => line.key.includes("bitstamp")),
    underRows
  )
  assert.deepEqual(
    bitstamp.map((frame) => frame.event),
    ["trade", "trade", "data", "trade", "order_filled", "book"]
  )
  const poly = unknown("poly_notes", polyLines, polyRows)
  assert.equal(poly.length, 9)
  // One event of a list that nobody knows: the others of the list are in their tables.
  const inList = rows.poly_notes.filter((row) => row.extra !== "{}")
  assert.deepEqual(
    inList.map((row) => [row.event, row.extra, row.body]).sort(),
    [
      [
        "lake: unknown type",
        '{"part":2}',
        `{"event_type":"auction","market":"${CONDITION}"}`,
      ],
      ["lake: unknown type", '{"part":3}', '"x"'],
    ]
  )
  assert.ok(
    rows.poly_trades.some(
      (row) =>
        row.src_line === inList[0].src_line &&
        row.src_key === inList[0].src_key &&
        row.part === 1
    )
  )
  assert.ok(
    rows.poly_quotes.some(
      (row) =>
        row.src_line === inList[0].src_line &&
        row.src_key === inList[0].src_key &&
        row.part === 4
    )
  )
})

test("a number that no row could give back sends its frame to notes, whole (S1's rule: frames.sql, part 4)", () => {
  const whole = (table, lines) =>
    rows[table]
      .filter((row) => row.event === "lake: inexact number")
      .map((row) => {
        const line = lines.find(
          (l) => l.key === row.src_key && l.n === row.src_line
        )
        assert.equal(row.body, frameText(line), where(line))
        assert.equal(row.extra, "{}", where(line))
        return row.body
      })
  // Kraken: a price level in an unknown form, and a number inside an unknown field. Bitstamp: an id beyond 64 bits.
  // Coinbase: an unknown field with more digits than a float holds.
  assert.deepEqual(
    whole("under_notes", underLines)
      .map(
        (body) =>
          /64000\.123456789012345678|"trade_id":7300|"id":8100|"trade_id":9004/.exec(
            body
          )?.[0]
      )
      .sort(),
    [
      '"id":8100',
      '"trade_id":7300',
      '"trade_id":9004',
      "64000.123456789012345678",
    ]
  )
  // Polymarket: one event, a list of events (one note for the list), and a page of the list of events.
  assert.deepEqual(
    whole("poly_notes", polyLines)
      .map((body) => /^\[|"event_type":"book"|"events":/.exec(body)?.[0])
      .sort(),
    ['"event_type":"book"', '"events":', "["]
  )
  // Where every digit is kept, the frame stays in its table: a Kraken number of 38 digits in its column, one in a
  // field of Kraken's own object in `extra`, and an event of Polymarket's whose `body` is the frame's own text.
  assert.equal(
    only(
      "under_trades",
      (row) => row.trade_id === "7301",
      "the trade with a new number"
    ).extra,
    '{"new_number":0.12345678901234567890123}'
  )
  assert.ok(rows.under_trades.some((row) => row.trade_id === "7100"))
  assert.ok(
    only(
      "poly_life",
      (row) => row.market_id === "9901",
      "the event with a long number"
    ).body.includes('"n":0.12345678901234567890123')
  )
})

test("a line that cannot be read lands in notes with its text", () => {
  const unreadable = (table) =>
    rows[table].filter((row) => row.event === "lake: unreadable")
  const texts = unreadable("under_notes").map((row) => row.body)
  for (const text of [
    '{"channel":"heartbeat"}',
    'no time\t{"channel":"heartbeat"}',
    `${BigInt(T0 + 304) * 1_000_000_000n + 1n}\tnot a frame`,
    `${BigInt(T0 + 303) * 1_000_000_000n + 2n}\t{"channel":"trade","type":"update","data":[{"symbol":"BTC/USD","pri`,
    `${BigInt(T0 + 303) * 1_000_000_000n + 1n}\t{"channel":"heartbeat","channel":"twice"}`,
    `${BigInt(T0 + 303) * 1_000_000_000n + 3n}\t[1,2]`,
    `${BigInt(T0 + 303) * 1_000_000_000n + 4n}\t`,
  ])
    assert.ok(
      texts.includes(text),
      `under_notes lacks the line ${JSON.stringify(text)}`
    )
  assert.equal(texts.length, 7)
  // A line without a time has recv_ns 0, a line with one keeps it.
  assert.deepEqual(
    [
      ...new Set(unreadable("under_notes").map((row) => row.recv_ns === "0")),
    ].sort(),
    [false, true]
  )
  assert.deepEqual(
    unreadable("poly_notes")
      .map((row) => row.body.slice(row.body.indexOf("\t") + 1))
      .sort(),
    ['"PONG"', "PONG", `{"event_type":"book","market":"${CONDITION}","asset`]
  )
})

test("notes: the recorder's own lines and what an exchange says beside prices, with the stream", () => {
  const events = (table, stream) =>
    rows[table]
      .filter(inFile(stream, false))
      .sort((a, b) => a.src_line - b.src_line)
      .map((row) => row.event)
  assert.deepEqual(events("under_notes", "kraken-BTC"), [
    "connected",
    "status",
    "subscribe",
    "subscribe",
    "heartbeat",
    "unsubscribe",
    "subscribe",
    "disconnected",
    "stopped",
  ])
  assert.deepEqual(events("under_notes", "bitstamp-BTC"), [
    "connected",
    "bts:subscription_succeeded",
    "bts:subscription_succeeded",
    "bts:subscription_succeeded",
    "no book",
    "bts:request_reconnect",
    "disconnected",
  ])
  assert.deepEqual(events("poly_notes", "poly-00"), [
    "connected",
    "PONG",
    "disconnected",
  ])
  assert.ok(
    rows.under_notes.every(
      (row) => row.extra === "{}" && row.ts_ms === "0" && row.sent_ms === "0"
    )
  )
  // Kraken's list of assets and pairs (R1's stream) is a kind that is known, with the frame whole in `body`.
  const instruments = rows.under_notes
    .filter((row) => row.stream === "kraken-instrument")
    .sort((a, b) => a.src_line - b.src_line)
  assert.deepEqual(
    instruments.map((row) => [row.event, parse(row.body).type ?? null]),
    [
      ["connected", "tape"],
      ["instrument", "snapshot"],
      ["instrument", "update"],
    ]
  )
  assert.ok(
    instruments[1].body.includes('"multiplier":0.5') &&
      instruments[1].body.includes('"margin_rate":0.025000'),
    "body is the frame's own text"
  )
  assert.ok(
    rows.under_notes.every((row) =>
      [
        "kraken-BTC",
        "bitstamp-BTC",
        "kraken-instrument",
        "coinbase-BTC",
        "coinbase-BIP-20DEC30-CDE",
      ].includes(row.stream)
    )
  )
  assert.equal(
    only(
      "under_notes",
      (row) => row.event === "bts:error",
      "Bitstamp's refusal"
    ).stream,
    "bitstamp-BTC"
  )
})

test("Polymarket: a book, its changes, a trade and the best prices in their columns", () => {
  const book = only(
    "poly_book_full",
    (row) => row.part === 1 && row.stream === "poly-00",
    "the first book of the list"
  )
  // The whole book of a full hour comes on a stream of its own (apps/tape/poly.go), and the row says which.
  assert.deepEqual(
    rows.poly_book_full
      .filter((row) => row.stream !== "poly-00")
      .map((row) => [row.stream, row.hash, row.part, row.extra]),
    [["poly-whole-00", "made-up-whole", 1, "{}"]]
  )
  for (const table of POLY_TABLES.filter((t) => t !== "poly_notes"))
    assert.ok(
      rows[table].every(
        (row) => row.stream === /stream=([^/]+)/.exec(row.src_key)[1]
      ),
      `${table}: stream is the stream of the row's file`
    )
  assert.deepEqual(
    { ...book, recv_ns: "", node: "", src_key: "", src_line: 0 },
    {
      recv_ns: "",
      node: "",
      src_key: "",
      src_line: 0,
      ts_ms: "1893456000100",
      sent_ms: "0",
      extra: "{}",
      condition_id: CONDITION,
      asset_id: YES,
      stream: "poly-00",
      part: 1,
      bids: [
        { price: "0.47", size: "120.5" },
        { price: "0.48", size: "30" },
      ],
      asks: [
        { price: "0.55", size: "10" },
        { price: "0.52", size: "25.25" },
      ],
      hash: "made-up-hash-1",
      epoch: "01900000-0000-7000-8000-000000000001",
      seq: "41",
      tick_size: "0.01",
      last_trade_price: "0.5",
      min_order_size: null,
      neg_risk: null,
    }
  )
  const alone = only(
    "poly_book_full",
    (row) => row.ts_ms === "1893456003100",
    "the book that came alone"
  )
  assert.deepEqual(
    [alone.part, alone.min_order_size, alone.neg_risk, alone.epoch],
    [0, "5", false, null]
  )
  const changes = rows.poly_book_changes.filter(
    (row) => row.ts_ms === "1893456001200"
  )
  assert.deepEqual(
    sorted(changes, "change").map((row) => [
      row.change,
      row.asset_id,
      row.side,
      row.price,
      row.size,
      row.best_bid,
      row.best_ask,
      row.seq,
      row.condition_id,
    ]),
    [
      [1, YES, "BUY", "0.49", "12", "0.49", "0.52", "42", CONDITION],
      [2, NO, "SELL", "0.51", "12", "0.48", "0.51", null, CONDITION],
    ]
  )
  const trade = only("poly_trades", inFile("poly-00", false), "the trade")
  assert.deepEqual(
    [
      trade.asset_id,
      trade.price,
      trade.size,
      trade.side,
      trade.fee_rate_bps,
      trade.ts_ms,
      trade.transaction_hash,
    ],
    [
      YES,
      "0.52",
      "5.217767",
      "BUY",
      "0",
      "1893456002100",
      `0xfeed${"0".repeat(59)}1`,
    ]
  )
  const quote = only("poly_quotes", inFile("poly-00", false), "the best prices")
  assert.deepEqual(
    [quote.asset_id, quote.best_bid, quote.best_ask, quote.spread, quote.ts_ms],
    [YES, "0.49", "0.52", "0.03", "1893456001300"]
  )
})

test("Polymarket: the life of a market, with the whole event in body", () => {
  const life = (type) =>
    only(
      "poly_life",
      (row) => inFile("poly-00", false)(row) && row.event_type === type,
      type
    )
  const opened = life("new_market")
  assert.deepEqual(
    [
      opened.market_id,
      opened.question,
      opened.slug,
      opened.asset_ids.length,
      opened.outcomes,
      opened.ts_ms,
      opened.asset_id,
    ],
    [
      "990001",
      "Will the made-up thing happen before 2031?",
      "will-the-made-up-thing-happen-before-2031",
      2,
      ["Yes", "No"],
      "1893456005100",
      "",
    ]
  )
  const resolved = life("market_resolved")
  assert.deepEqual(
    [
      resolved.condition_id,
      resolved.winning_asset_id,
      resolved.winning_outcome,
      resolved.asset_ids,
    ],
    [CONDITION, YES, "Yes", [YES, NO]]
  )
  const tick = life("tick_size_change")
  assert.deepEqual(
    [tick.asset_id, tick.old_tick_size, tick.new_tick_size],
    [YES, "0.01", "0.001"]
  )
  // A frame of one event: body is the frame's own text.
  for (const row of [opened, resolved, tick]) {
    const line = polyLines.find(
      (l) => l.key === row.src_key && l.n === row.src_line
    )
    assert.equal(row.body, frameText(line))
  }
  // Fields in another form leave their columns empty and lose nothing: body has them.
  const strange = only(
    "poly_life",
    (row) =>
      inFile("poly-00", true)(row) &&
      row.event_type === "market_resolved" &&
      // 9901 is the end with a long number: its own test is "a number that no row could give back".
      row.market_id !== "9901",
    "the strange end"
  )
  assert.deepEqual(
    [
      strange.market_id,
      strange.asset_ids,
      strange.winning_asset_id,
      strange.ts_ms,
      strange.extra,
    ],
    [null, [], null, "0", "{}"]
  )
})

test("Polymarket: every market of the list of events, one row a market, with the event beside it", () => {
  const page = rows.poly_markets.filter(
    (row) => inFile("poly-events", false)(row) && row.src_line === 1
  )
  assert.deepEqual(
    sorted(page, "event_no", "market_no").map((row) => [
      row.event_no,
      row.market_no,
      row.event_id,
      row.market_id,
      row.condition_id,
    ]),
    [
      [1, 1, "5001", "990000", CONDITION],
      [1, 2, "5001", "990001", `0xc0ffee${"0".repeat(57)}2`],
      [2, 0, "5002", null, ""],
    ]
  )
  const first = sorted(page, "event_no", "market_no")[0]
  assert.deepEqual(
    {
      asset_ids: first.asset_ids,
      outcomes: first.outcomes,
      question: first.question,
      slug: first.slug,
      start_date: first.start_date,
      end_date: first.end_date,
      active: first.active,
      closed: first.closed,
      neg_risk: first.neg_risk,
      event_slug: first.event_slug,
      event_title: first.event_title,
      tags: first.tags,
      next_cursor: first.next_cursor,
      ts_ms: first.ts_ms,
      part: first.part,
      extra: first.extra,
    },
    {
      asset_ids: [YES, NO],
      outcomes: ["Yes", "No"],
      question: "Will made-up thing 990000 happen?",
      slug: "made-up-thing-990000",
      start_date: "2029-12-01 15:30:00.123",
      end_date: "2030-06-30 12:00:00.000",
      active: true,
      closed: false,
      neg_risk: false,
      event_slug: "made-up-event",
      event_title: "A made-up event",
      tags: ["weather", "made-up"],
      next_cursor: "bWFkZS11cA==",
      ts_ms: `${T0}250`,
      part: 0,
      extra: "{}",
    }
  )
  assert.ok(
    !("markets" in JSON.parse(first.event)),
    "the markets of an event are in rows, not in `event` once more"
  )
  assert.equal(JSON.parse(first.body).feeSchedule.rate, 0.02)
  // The last page has no cursor, one event can be a line, and events can come as a list.
  const forms = rows.poly_markets.filter(
    (row) => inFile("poly-events", false)(row) && row.src_line > 1
  )
  assert.deepEqual(
    sorted(forms, "src_line", "part").map((row) => [
      row.src_line,
      row.part,
      row.event_no,
      row.market_no,
      row.event_id,
      row.next_cursor,
    ]),
    [
      [3, 0, 1, 1, "5003", null],
      [5, 0, 0, 1, "5003", null],
      [7, 1, 0, 0, "5002", null],
      [7, 2, 0, 1, "5003", null],
    ]
  )
  // Lists that come as real lists and not as text.
  const real = only(
    "poly_markets",
    (row) => row.condition_id === "0xc0ffee05",
    "the market with real lists"
  )
  assert.deepEqual(
    [real.asset_ids, real.outcomes, real.end_date, real.active, real.market_id],
    [["5001", "5002"], ["Up", "Down"], null, null, null]
  )
})

const KALSHI_PRICE = "Nullable(Decimal(18, 4))"
const KALSHI_SIZE = "Nullable(Decimal(18, 2))"
const BOTH = [
  ["second", "DateTime('UTC')"],
  ["kalshi_ticker", "String"],
  ["condition_id", "String"],
  ["asset_id", "String"],
  ["kind", "String"],
  ["differs", "String"],
  ["kalshi_side", "String"],
  ["kalshi_recv_ns", "Nullable(UInt64)"],
  ["kalshi_bid", KALSHI_PRICE],
  ["kalshi_ask", KALSHI_PRICE],
  ["kalshi_bid_size", KALSHI_SIZE],
  ["kalshi_ask_size", KALSHI_SIZE],
  ["kalshi_side_bid", KALSHI_PRICE],
  ["kalshi_side_ask", KALSHI_PRICE],
  ["kalshi_side_bid_size", KALSHI_SIZE],
  ["kalshi_side_ask_size", KALSHI_SIZE],
  ["poly_recv_ns", "Nullable(UInt64)"],
  ["poly_bid", DECIMAL],
  ["poly_ask", DECIMAL],
  ["poly_bid_size", DECIMAL],
  ["poly_ask_size", DECIMAL],
]
const PRICES = BOTH.map(([name]) => name).filter((name) =>
  /_(bid|ask)(_size)?$/.test(name)
)
/** The rows of one pair: minute and second, then the twelve prices and sizes in the order of BOTH. */
const pairRows = (ticker, asset) =>
  rows.both
    .filter((row) => row.kalshi_ticker === ticker && row.asset_id === asset)
    .map((row) => [row.second.slice(-5), ...PRICES.map((name) => row[name])])
const SILENT = [null, null, null, null]
const KALSHI_SILENT = [...SILENT, ...SILENT]

test("both: its columns and their types", () => {
  assert.deepEqual(types.both, BOTH)
})

test("both: a pair and second is there once, however often R3 has written the pair", () => {
  const seen = rows.both.map(
    (row) => `${row.kalshi_ticker} ${row.asset_id} ${row.second}`
  )
  assert.deepEqual(
    seen.filter((at, i) => seen.indexOf(at) !== i),
    [],
    "poly_both.sql takes the newest row of a pair in `pairs`: `match` holds one for each run of R3"
  )
  // The newest word of a pair counts: the first run called this pair `near`, without an end.
  assert.deepEqual(
    [
      ...new Set(
        rows.both.map(
          (row) =>
            `${row.kalshi_ticker} ${row.asset_id === YES ? "YES" : "NO"} ${row.kind} ${row.differs}|${row.kalshi_side}`
        )
      ),
    ].sort(),
    [
      `${KALSHI_YES} NO same |no`,
      `${KALSHI_YES} YES same |yes`,
      `${KALSHI_OTHER} NO near Made up: another index.|`,
    ]
  )
  assert.ok(rows.both.every((row) => row.condition_id === CONDITION))
  // No pair, no row: the market that `match` does not name is not there.
  assert.ok(!rows.both.some((row) => row.kalshi_ticker.includes("UNMATCHED")))
})

test("both: the last word of each second on both sides, and a size only for the price that is the best at its end", () => {
  assert.deepEqual(pairRows(KALSHI_YES, YES), [
    // Kalshi: the last message of the second. Polymarket: the whole book, best bid 0.48 and best ask 0.52.
    // Nothing before `from_ts` of the pair: not Kalshi's message of 23:59:59.
    [
      "00:00",
      "0.47",
      "0.5",
      "150",
      "200",
      "0.47",
      "0.5",
      "150",
      "200",
      "0.48",
      "0.52",
      "30",
      "25.25",
    ],
    // A change at the bid names its size. Nothing said the size at the ask in this second, and Kalshi said nothing.
    ["00:01", ...KALSHI_SILENT, "0.49", "0.52", "12", null],
    // The trade took from the ask.
    [
      "00:02",
      "0.47",
      "0.51",
      "150",
      "80",
      "0.47",
      "0.51",
      "150",
      "80",
      "0.49",
      "0.52",
      null,
      "20.032233",
    ],
    ["00:03", ...KALSHI_SILENT, "0.49", "0.53", "12", "8"],
    // The size that was said stood at 0.5. The best bid is 0.51 now, and nothing said what stands there.
    ["00:04", ...KALSHI_SILENT, "0.51", "0.53", null, null],
    // Two books in one frame: the second one counts (`part`). Its size at the ask stood at 0.53, and the best ask
    // is 0.52 at the end.
    ["00:05", ...KALSHI_SILENT, "0.51", "0.52", "4", null],
    // Five changes in one frame: the last one counts (`change`). The sizes are those said at the best prices, 3 and
    // 8, not the later ones behind them, 77 and 99. The change that names no best price takes no price away.
    ["00:06", ...KALSHI_SILENT, "0.515", "0.52", "3", "8"],
    // Nothing after `to_ts` of the pair: not Kalshi's second 07, not Polymarket's frames of 00:05:00.
  ])
})

test("both: the other outcome stands beside the NO side of the Kalshi market, and the row says so", () => {
  // kalshi_side `no`: kalshi_side_bid is 1 - the YES ask with the size at the YES ask, kalshi_side_ask 1 - the YES bid.
  assert.deepEqual(pairRows(KALSHI_YES, NO), [
    // Polymarket said a book without a level.
    [
      "00:00",
      "0.47",
      "0.5",
      "150",
      "200",
      "0.5",
      "0.53",
      "200",
      "150",
      ...SILENT,
    ],
    ["00:01", ...KALSHI_SILENT, "0.48", "0.51", null, "12"],
    [
      "00:02",
      "0.47",
      "0.51",
      "150",
      "80",
      "0.49",
      "0.53",
      "80",
      "150",
      ...SILENT,
    ],
    // A book without a bid.
    ["00:03", ...KALSHI_SILENT, null, "0.51", null, "12"],
  ])
  // `match` names no side for this pair: there is nothing to compare, and nothing before the pair's `from_ts`,
  // one second later than the other pair's, on either side.
  assert.deepEqual(pairRows(KALSHI_OTHER, NO), [
    ["00:01", ...KALSHI_SILENT, "0.48", "0.51", null, "12"],
    ["00:03", "0.21", "0.3", "5", "6", ...SILENT, null, "0.51", null, "12"],
  ])
})

test("both: recv_ns says whether a side spoke, and the head's way to carry its last word forward holds", () => {
  const said = rows.both
    .filter((row) => row.kalshi_ticker === KALSHI_YES && row.asset_id === NO)
    .map((row) => [row.second.slice(-5), row.kalshi_recv_ns, row.poly_recv_ns])
  const ns = (second, n) =>
    `${BigInt(T0 + second) * 1_000_000_000n + BigInt(n)}`
  assert.deepEqual(said, [
    // Both rows have no Polymarket price. In 00:00 it said so (an empty book), in 00:02 it said nothing.
    ["00:00", ns(0, 9), ns(0, 2)],
    ["00:01", null, ns(1, 1)],
    ["00:02", ns(2, 1), null],
    ["00:03", null, ns(3, 1)],
  ])
  // The time of a side is that of its last word in the second, and a change that names no best price is no word.
  assert.deepEqual(
    rows.both
      .filter((row) => row.asset_id === YES && /00:0[46]$/.test(row.second))
      .map((row) => row.poly_recv_ns),
    [ns(4, 2), ns(6, 1)]
  )
  assert.deepEqual(
    rows.both_carried.map((row) => [row.second.slice(-5), ...row.carried]),
    [
      ["00:00", ...SILENT],
      ["00:01", "0.48", "0.51", null, "12"],
      // Said nothing: the word of 00:01 stands.
      ["00:02", "0.48", "0.51", null, "12"],
      // Said a book without a bid: the bid of 00:01 is gone and does not come back.
      ["00:03", null, "0.51", null, "12"],
    ]
  )
})

test("both: a question for one pair and a minute reads that pair's minute and not the tables", () => {
  const TABLE_ROWS = 32768
  assert.deepEqual(rows.both_asked, [{ rows: "60" }])
  const read = Object.fromEntries(
    rows.both_read.map((row) => [row.table, Number(row.rows)])
  )
  for (const table of [
    "quotes",
    "poly_quotes",
    "poly_book_changes",
    "poly_book_full",
  ])
    assert.ok(
      // One pair has 512 rows in each table, its minute 60. A mark is 8 rows, so a few more are read than asked.
      read[table] >= 60 && read[table] <= 128,
      `a question for one of 64 pairs and 60 of 512 seconds reads ${read[table]} of ${TABLE_ROWS} rows of ${table}: ` +
        `the filter on kalshi_ticker, asset_id and second no longer reaches the table's sort key in poly_both.sql`
    )
})
