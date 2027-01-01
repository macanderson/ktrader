// What the tests of this folder share. Parts: 1 the contract's columns, 2 run ClickHouse once over
// a folder of raw files, 3 how a row gives its frame back.
//
// The maps in parts 1 and 3 say the contract a second time on purpose: which field of Kalshi is
// which column. A change of a `.sql` file that moves a field fails until this file agrees.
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
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
/** The made-up frames of `../testdata`, one file for each stream. */
export const testdata = join(here, "..", "testdata")

// 1 The contract: `notes/platform/all-data/SPEC.md` of ktrader-data, "Tables from the tape".
export const COMMON = [
  ["recv_ns", "UInt64"],
  ["node", "String"],
  ["src_key", "String"],
  ["src_line", "UInt32"],
  ["ts_ms", "Int64"],
  ["sent_ms", "Int64"],
  ["extra", "String"],
]
export const COLUMNS = {
  book_changes: [
    "ticker",
    "market_id",
    "side",
    "price",
    "delta",
    "clock",
    "sid",
    "seq",
  ],
  book_full: ["ticker", "market_id", "yes", "no", "clock", "sid", "seq"],
  trades: [
    "ticker",
    "trade_id",
    "yes_price",
    "no_price",
    "qty",
    "taker_side",
    "taker_outcome_side",
    "taker_book_side",
    "is_block",
    "sid",
    "seq",
  ],
  quotes: [
    "ticker",
    "market_id",
    "price",
    "bid",
    "ask",
    "bid_size",
    "ask_size",
    "last_size",
    "volume",
    "open_interest",
    "dollar_volume",
    "dollar_open_interest",
  ],
  life: [
    "kind",
    "event_type",
    "ticker",
    "event_ticker",
    "series",
    "open_ts",
    "close_ts",
    "result",
    "settlement_value",
    "body",
  ],
  index_1s: [
    "index_id",
    "value",
    "source_ts_ms",
    "avg_60s",
    "avg_60s_15min",
    "body",
  ],
  index_5hz: [
    "index_id",
    "value",
    "source_ts_ms",
    "avg_60s",
    "avg_60s_15min",
    "body",
  ],
  perp_changes: [
    "ticker",
    "market_id",
    "side",
    "price",
    "delta",
    "clock",
    "sid",
    "seq",
  ],
  perp_full: ["ticker", "market_id", "bid", "ask", "clock", "sid", "seq"],
  perp_trades: [
    "ticker",
    "trade_id",
    "price",
    "qty",
    "taker_side",
    "is_block",
    "sid",
    "seq",
  ],
  perp_quotes: [
    "ticker",
    "price",
    "bid",
    "ask",
    "bid_size",
    "ask_size",
    "last_size",
    "volume",
    "volume_notional",
    "volume_24h",
    "volume_24h_notional",
    "open_interest",
    "open_interest_notional",
    "reference_price",
    "reference_ts_ms",
    "settlement_mark_price",
    "settlement_mark_ts_ms",
    "liquidation_mark_price",
    "liquidation_mark_ts_ms",
    "funding_rate",
    "funding_next_ms",
    "funding_ts_ms",
  ],
  notes: ["event", "stream", "body"],
}
export const TABLES = Object.keys(COLUMNS)

// 2 Run ClickHouse once: frames.sql, then every table over every file of a folder.

export const clickhouse = process.env.CLICKHOUSE ?? "clickhouse"
const [wantedVersion] = readFileSync(
  join(here, "clickhouse-version.txt"),
  "utf8"
)
  .trim()
  .split(/\s+/)

/** The columns and the rows of every table, for every raw file in a folder. */
export function convert(folder) {
  let version
  try {
    version = execFileSync(clickhouse, ["local", "--version"], {
      encoding: "utf8",
    })
  } catch (error) {
    throw new Error(
      `ClickHouse ${wantedVersion} is needed and "${clickhouse}" did not start (${error.code ?? error.message}). ` +
        `Install it as the job "lake" of .github/workflows/ci.yml does, or name the program in CLICKHOUSE.`
    )
  }
  assert.ok(
    version.includes(` ${wantedVersion} `),
    `clickhouse-version.txt names ${wantedVersion}, and this is: ${version.trim()}`
  )
  const out = mkdtempSync(join(tmpdir(), "lake-sql-"))
  try {
    const sql = (name) => readFileSync(join(here, `${name}.sql`), "utf8")
    const queries = [
      // What the loader does for one file, here for all files at once. `_row_number` counts
      // from 0 in each file, empty lines included.
      `CREATE VIEW raw_lines AS SELECT substring(_path, ${folder.length + 2}) AS src_key,
         toUInt32(_row_number + 1) AS src_line, extract(_path, 'node=([^/]+)') AS node, line
       FROM file('${folder}/tape/v1/**/*.tsv', 'LineAsString');`,
      sql("frames"),
    ]
    for (const table of TABLES) {
      queries.push(
        `DESCRIBE (${sql(table)}\n) INTO OUTFILE '${out}/${table}.columns' FORMAT TSV;`,
        `SELECT *, lake_unknown('${table}', extra) AS unknown FROM (${sql(table)}\n)
         ORDER BY src_key, src_line INTO OUTFILE '${out}/${table}.rows' FORMAT JSONEachRow;`
      )
    }
    writeFileSync(join(out, "all.sql"), queries.join("\n"))
    execFileSync(
      clickhouse,
      [
        "local",
        // Without a path of its own, `clickhouse local` keeps views and functions of earlier runs
        // in ~/.local/share/clickhouse-local, and this test would read another program's `raw_lines`.
        "--path",
        join(out, "state"),
        "--queries-file",
        join(out, "all.sql"),
        "--output_format_json_quote_64bit_integers=1",
        "--output_format_json_quote_decimals=1",
        "--output_format_decimal_trailing_zeros=1",
        "--print_pretty_type_names=0",
        // Not the default: no column may depend on how the session parses a float.
        "--precise_float_parsing=0",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    )
    const result = {}
    for (const table of TABLES) {
      result[table] = {
        columns: readFileSync(join(out, `${table}.columns`), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => line.split("\t").slice(0, 2)),
        rows: readFileSync(join(out, `${table}.rows`), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      }
    }
    return result
  } catch (error) {
    throw new Error(`ClickHouse failed:\n${error.stderr ?? error.message}`)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

/** Every non-empty line of a folder: its file, its line number from 1, and its text. */
export function rawLines(folder) {
  const lines = []
  for (const name of readdirSync(folder, { recursive: true })) {
    if (!name.endsWith(".tsv")) continue
    const key = relative(folder, join(folder, name)).split("\\").join("/")
    readFileSync(join(folder, name), "utf8")
      .split("\n")
      .forEach((line, index) => {
        if (line !== "") lines.push({ key, at: index + 1, line })
      })
  }
  return lines
}

// 3 How a row gives its frame back. `frame` and `msg` map a field of Kalshi to a column.
// A column that is null holds nothing: the field was missing, or it is in `extra`. Three kinds
// of column are never null and hold nothing as '' (`key`), as [] (`levels`) and as 0 (the times). `extra` has the fields of `msg` by name and those around it in `_frame`.

const int = (column) => ({ column, read: Number })
const key = (column) => ({ column, nothing: "" })
const levels = (column) => ({
  column,
  nothing: [],
  read: (side) => side.map((level) => [level.price, level.qty]),
})
/** An object whose fields are columns: it is there only when all of them are. */
const nested = (fields) => ({ fields })
export const BACK = {
  book_changes: {
    type: "orderbook_delta",
    frame: { sid: int("sid"), seq: int("seq") },
    msg: {
      market_ticker: key("ticker"),
      market_id: "market_id",
      side: "side",
      price_dollars: "price",
      delta_fp: "delta",
      clock: int("clock"),
    },
  },
  book_full: {
    type: "orderbook_snapshot",
    frame: { sid: int("sid"), seq: int("seq") },
    msg: {
      market_ticker: key("ticker"),
      market_id: "market_id",
      yes_dollars_fp: levels("yes"),
      no_dollars_fp: levels("no"),
      clock: int("clock"),
    },
  },
  trades: {
    type: "trade",
    frame: { sid: int("sid"), seq: int("seq") },
    msg: {
      market_ticker: key("ticker"),
      trade_id: key("trade_id"),
      yes_price_dollars: "yes_price",
      no_price_dollars: "no_price",
      count_fp: "qty",
      taker_side: "taker_side",
      taker_outcome_side: "taker_outcome_side",
      taker_book_side: "taker_book_side",
      is_block_trade: "is_block",
    },
  },
  quotes: {
    type: "ticker",
    frame: {},
    msg: {
      market_ticker: key("ticker"),
      market_id: "market_id",
      price_dollars: "price",
      yes_bid_dollars: "bid",
      yes_ask_dollars: "ask",
      yes_bid_size_fp: "bid_size",
      yes_ask_size_fp: "ask_size",
      last_trade_size_fp: "last_size",
      volume_fp: "volume",
      open_interest_fp: "open_interest",
      dollar_volume: int("dollar_volume"),
      dollar_open_interest: int("dollar_open_interest"),
    },
  },
  perp_changes: {
    type: "orderbook_delta",
    frame: { sid: int("sid"), seq: int("seq") },
    msg: {
      market_ticker: key("ticker"),
      market_id: "market_id",
      side: "side",
      price: "price",
      delta: "delta",
      clock: int("clock"),
    },
  },
  perp_full: {
    type: "orderbook_snapshot",
    frame: { sid: int("sid"), seq: int("seq") },
    msg: {
      market_ticker: key("ticker"),
      market_id: "market_id",
      bid: levels("bid"),
      ask: levels("ask"),
      clock: int("clock"),
    },
  },
  perp_trades: {
    type: "trade",
    frame: { sid: int("sid"), seq: int("seq") },
    msg: {
      market_ticker: key("ticker"),
      trade_id: key("trade_id"),
      price: "price",
      count: "qty",
      taker_side: "taker_side",
      is_block_trade: "is_block",
    },
  },
  perp_quotes: {
    type: "ticker",
    frame: {},
    msg: {
      market_ticker: key("ticker"),
      price: "price",
      bid: "bid",
      ask: "ask",
      bid_size_fp: "bid_size",
      ask_size_fp: "ask_size",
      last_trade_size_fp: "last_size",
      volume: "volume",
      volume_notional_value_dollars: "volume_notional",
      volume_24h: "volume_24h",
      volume_24h_notional_value_dollars: "volume_24h_notional",
      open_interest: "open_interest",
      open_interest_notional_value_dollars: "open_interest_notional",
      reference_price: nested({
        price: "reference_price",
        ts_ms: int("reference_ts_ms"),
      }),
      settlement_mark_price: nested({
        price: "settlement_mark_price",
        ts_ms: int("settlement_mark_ts_ms"),
      }),
      liquidation_mark_price: nested({
        price: "liquidation_mark_price",
        ts_ms: int("liquidation_mark_ts_ms"),
      }),
      funding_rate: nested({
        rate: "funding_rate",
        next_funding_time_ms: int("funding_next_ms"),
        ts_ms: int("funding_ts_ms"),
      }),
    },
  },
}

/** The fields that the columns of `row` hold, as Kalshi names them. */
function fromColumns(row, fields) {
  const back = {}
  for (const [name, how] of Object.entries(fields)) {
    if (how.fields) {
      const inner = fromColumns(row, how.fields)
      if (Object.keys(inner).length === Object.keys(how.fields).length)
        back[name] = inner
      else assert.deepEqual(inner, {}, `${name}: all of its columns or none`)
      continue
    }
    const column = how.column ?? how
    assert.ok(column in row, `column ${column}`)
    const value = row[column]
    if (value === null) {
      assert.ok(how.nothing === undefined, `${column} is never null`)
      continue
    }
    if (
      how.nothing !== undefined &&
      JSON.stringify(value) === JSON.stringify(how.nothing)
    )
      continue
    back[name] = how.read ? how.read(value) : value
  }
  return back
}

/** The frame that a row of a table without `body` stands for. */
export function frameOf(table, row) {
  const how = BACK[table]
  const extra = JSON.parse(row.extra)
  const { _frame: around = {}, ...rest } = extra
  const frame = { type: how.type, ...fromColumns(row, how.frame) }
  if (row.sent_ms !== "0") frame.sending_ts_ms = Number(row.sent_ms)
  const msg = fromColumns(row, how.msg)
  if (row.ts_ms !== "0") msg.ts_ms = Number(row.ts_ms)
  for (const name of Object.keys(rest)) {
    assert.ok(!(name in msg), `${table}: ${name} is in a column and in extra`)
  }
  for (const name of Object.keys(around)) {
    assert.ok(
      !(name in frame),
      `${table}: ${name} of the frame is in a column and in extra`
    )
  }
  Object.assign(msg, rest)
  if (Object.keys(msg).length > 0) frame.msg = msg
  return { ...frame, ...around }
}

/** A JSON number's value as text, the same for `1.50`, `1.5` and `15e-1`. */
function numberForm(source) {
  const [, sign, whole, part = "", power = "0"] =
    /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([-+]?\d+))?$/.exec(source)
  const digits = (whole + part).replace(/^0+/, "")
  const kept = digits.replace(/0+$/, "")
  if (kept === "") return `${sign}0`
  return `${sign}${kept}e${Number(power) - part.length + digits.length - kept.length}`
}

/** JSON.parse rounds a number to a double. This keeps what the text says. */
export const exact = (text) =>
  JSON.parse(text, (_name, value, { source }) =>
    typeof value === "number" ? { number: numberForm(source) } : value
  )
