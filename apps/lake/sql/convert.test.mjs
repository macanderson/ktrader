// Proves the conversion of S1: every made-up frame of ../testdata goes through the SQL of this
// folder and comes back from its row, field by field, `extra` included.
//
// Run: node --test apps/lake/sql/convert.test.mjs, with the ClickHouse of `clickhouse-version.txt`
// on the path or named in CLICKHOUSE.
// Parts: 1 run ClickHouse once, 2 how a row gives its frame back, 3 the tests.
//
// The maps in part 2 say the contract a second time on purpose: which field of Kalshi is which
// column. A change of a `.sql` file that moves a field fails here until this file agrees.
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
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const testdata = join(here, "..", "testdata")

// The contract: `notes/platform/all-data/SPEC.md` of ktrader-data, "Tables from the tape".
const COMMON = [
  ["recv_ns", "UInt64"],
  ["node", "String"],
  ["src_key", "String"],
  ["src_line", "UInt32"],
  ["ts_ms", "Int64"],
  ["sent_ms", "Int64"],
  ["extra", "String"],
]
const COLUMNS = {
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
const TABLES = Object.keys(COLUMNS)

// 1 Run ClickHouse once: frames.sql, then every table over every file of the testdata.

const clickhouse = process.env.CLICKHOUSE ?? "clickhouse"
const [wantedVersion] = readFileSync(
  join(here, "clickhouse-version.txt"),
  "utf8"
)
  .trim()
  .split(/\s+/)

function convert() {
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
      `CREATE VIEW raw_lines AS SELECT substring(_path, ${testdata.length + 2}) AS src_key,
         toUInt32(_row_number + 1) AS src_line, extract(_path, 'node=([^/]+)') AS node, line
       FROM file('${testdata}/tape/v1/**/*.tsv', 'LineAsString');`,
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

/** Every non-empty line of the testdata: its file, its line number from 1, and its text. */
function rawLines() {
  const lines = []
  for (const name of readdirSync(testdata, { recursive: true })) {
    if (!name.endsWith(".tsv")) continue
    const key = relative(testdata, join(testdata, name)).split("\\").join("/")
    readFileSync(join(testdata, name), "utf8")
      .split("\n")
      .forEach((line, index) => {
        if (line !== "") lines.push({ key, at: index + 1, line })
      })
  }
  return lines
}

const converted = convert()
const lines = rawLines()
const lineOf = new Map(lines.map((line) => [`${line.key}:${line.at}`, line]))
const textOf = (row) => {
  const { line } = lineOf.get(`${row.src_key}:${row.src_line}`)
  return line.slice(line.indexOf("\t") + 1)
}
const rowsOf = (table) => converted[table].rows
const rowWith = (table, needle) => {
  const found = rowsOf(table).filter((row) => textOf(row).includes(needle))
  assert.equal(found.length, 1, `one row of ${table} with ${needle}`)
  return found[0]
}

// 2 How a row gives its frame back. `frame` and `msg` map a field of Kalshi to a column.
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
const BACK = {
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
function frameOf(table, row) {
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
const exact = (text) =>
  JSON.parse(text, (_name, value, { source }) =>
    typeof value === "number" ? { number: numberForm(source) } : value
  )

// 3 The tests.

test("every table has the common columns first, then the columns of the contract", () => {
  for (const table of TABLES) {
    const { columns } = converted[table]
    assert.deepEqual(columns.slice(0, COMMON.length), COMMON, table)
    assert.deepEqual(
      columns.slice(COMMON.length).map(([name]) => name),
      COLUMNS[table],
      table
    )
    for (const [name, type] of columns) {
      assert.ok(
        !/Float/.test(type) || name === "funding_rate",
        `${table}.${name} is ${type}: no price or size is a float`
      )
    }
  }
})

test("every line that is not empty is one row of one table", () => {
  const seen = new Map()
  for (const table of TABLES) {
    for (const row of rowsOf(table)) {
      const at = `${row.src_key}:${row.src_line}`
      assert.ok(
        lineOf.has(at),
        `${table} has a row of ${at}, which is no line of the testdata`
      )
      assert.ok(!seen.has(at), `${at} is in ${seen.get(at)} and in ${table}`)
      seen.set(at, table)
    }
  }
  assert.equal(seen.size, lines.length)
  // Real files have an empty line after each frame, and so has the testdata.
  assert.ok(lines.every((line) => line.at % 2 === 1))
})

test("every table gets a frame of its own", () => {
  for (const table of TABLES) assert.ok(rowsOf(table).length > 0, table)
})

test("a row knows where it came from", () => {
  for (const table of TABLES) {
    for (const row of rowsOf(table)) {
      const { line, key } = lineOf.get(`${row.src_key}:${row.src_line}`)
      assert.equal(row.node, /node=([^/]+)/.exec(key)[1])
      const tab = line.indexOf("\t")
      const time = line.slice(0, Math.max(tab, 0))
      assert.equal(row.recv_ns, /^[0-9]+$/.test(time) ? time : "0", line)
    }
  }
  assert.equal(rowsOf("trades")[0].node, "b")
  assert.equal(rowsOf("quotes")[0].node, "a")
})

for (const table of Object.keys(BACK)) {
  test(`${table}: the row gives the frame back, field by field`, () => {
    for (const row of rowsOf(table)) {
      assert.deepEqual(
        frameOf(table, row),
        JSON.parse(textOf(row)),
        textOf(row)
      )
    }
  })
}

test("a number in extra is the frame's number, digit for digit", () => {
  // The test above compares after JSON.parse, which rounds both sides alike.
  for (const table of Object.keys(BACK)) {
    for (const row of rowsOf(table)) {
      const frame = exact(textOf(row))
      const { _frame: around = {}, ...rest } = exact(row.extra)
      for (const [name, value] of Object.entries(rest))
        assert.deepEqual(value, frame.msg[name], `${name} of ${textOf(row)}`)
      for (const [name, value] of Object.entries(around))
        assert.deepEqual(value, frame[name], `${name} of ${textOf(row)}`)
    }
  }
  // Every number that a double or 64 bits hold comes back, however it is written.
  const kept = rowWith("trades", '"kept"')
  assert.equal(
    kept.extra,
    '{"kept":[0.30000000000000004,100000,1.5,18446744073709551615,-9223372036854775808,' +
      "9007199254740993,1e-7,-1500,5e-324,1.7976931348623157e308,0]," +
      '"said":"0.12345678901234567890123 and -1e-400, in a text"}'
  )
})

test("a frame with a number that no row could give back lands in notes, whole", () => {
  const inexact = rowsOf("notes").filter(
    (row) => row.event === "lake: inexact number"
  )
  assert.deepEqual(
    inexact.map((row) => /"msg":\{.*?,.*?,"(\w+)"/.exec(row.body)[1]),
    [
      "rounded",
      "past_64_bits",
      "digits",
      "tiny",
      "new_tomorrow",
      "minus_zero",
      "minus_zero_in_a_list",
    ]
  )
  for (const row of inexact) {
    assert.equal(row.body, textOf(row))
    assert.equal(row.stream, "trades")
  }
  // A table with `body` keeps such a frame: the number is in `body` as it came.
  const life = rowWith("life", '"floor_strike":0.12345678901234567890123')
  assert.deepEqual([life.ticker, life.extra], ["KXMADEUP-30JAN01-T3", "{}"])
})

test("columns hold what the frame says, in the types the contract wants", () => {
  const delta = rowWith("book_changes", '"seq":3,')
  assert.deepEqual(
    { ...delta, recv_ns: 0, src_key: 0, src_line: 0 },
    {
      recv_ns: 0,
      node: "a",
      src_key: 0,
      src_line: 0,
      ts_ms: "1893456000003",
      sent_ms: "1893456000004",
      extra: '{"ts":"2030-01-01T00:00:00.102456Z"}',
      ticker: "KXMADEUP-30JAN01-T1",
      market_id: "11111111-1111-4111-8111-111111111111",
      side: "yes",
      price: "0.2200",
      delta: "12.00",
      clock: "101",
      sid: "7",
      seq: "3",
      unknown: [],
    }
  )
  const types = Object.fromEntries(converted.book_changes.columns)
  assert.equal(types.price, "Nullable(Decimal(18, 4))")
  assert.equal(types.delta, "Nullable(Decimal(18, 2))")
  assert.equal(types.ticker, "String")
  assert.equal(
    Object.fromEntries(converted.book_full.columns).yes,
    "Array(Tuple(price Decimal(18, 4), qty Decimal(18, 2)))"
  )
  assert.equal(
    Object.fromEntries(converted.trades.columns).is_block,
    "Nullable(Bool)"
  )

  const full = rowWith("book_full", '"seq":1,')
  assert.deepEqual(full.no, [
    { price: "0.5400", qty: "20.00" },
    { price: "0.5600", qty: "146.50" },
  ])
  assert.equal(full.ts_ms, "0")
  const empty = rowWith("book_full", '"seq":2,')
  assert.deepEqual(
    [empty.yes, empty.no, empty.market_id, empty.clock, empty.extra],
    [[], [], "", "0", "{}"]
  )

  const trade = rowWith("trades", "aaaaaaaa")
  assert.deepEqual(
    [
      trade.yes_price,
      trade.no_price,
      trade.qty,
      trade.taker_side,
      trade.is_block,
      trade.extra,
    ],
    ["0.3600", "0.6400", "136.00", "no", false, '{"ts":1893456000}']
  )
  const quote = rowsOf("quotes")[0]
  assert.deepEqual(
    [quote.bid, quote.ask, quote.bid_size, quote.ask_size, quote.dollar_volume],
    ["0.4500", "0.5300", "300.00", "150.00", "16948"]
  )
  assert.equal(
    quote.extra,
    '{"ts":1893456000,"time":"2030-01-01T00:00:00.302456Z","_frame":{"sid":12}}'
  )

  const perp = rowsOf("perp_quotes")[0]
  assert.deepEqual(
    [
      perp.volume_notional,
      perp.reference_price,
      perp.reference_ts_ms,
      perp.funding_rate,
      perp.funding_next_ms,
    ],
    ["121500.000000", "101.2000", "1893456000114", 0.000125, "1893459600000"]
  )
  assert.equal(rowWith("perp_quotes", "-1e-7").funding_rate, -1e-7)
  // toFloat64OrNull without precise_float_parsing reads this one as 0.00010776812216046621.
  assert.equal(
    rowWith("perp_quotes", "0.0001077681221604662").funding_rate,
    0.0001077681221604662
  )
})

test("a form that a column cannot hold stays whole in extra, and the column is empty", () => {
  const odd = rowWith("book_changes", '"0.22005"')
  assert.deepEqual(
    [
      odd.ticker,
      odd.market_id,
      odd.side,
      odd.price,
      odd.delta,
      odd.clock,
      odd.sid,
      odd.seq,
      odd.ts_ms,
      odd.sent_ms,
    ],
    ["", null, null, null, null, null, null, null, "0", "0"]
  )
  assert.deepEqual(JSON.parse(odd.extra), {
    market_ticker: "",
    market_id: null,
    clock: "105",
    price_dollars: "0.22005",
    delta_fp: 3,
    side: 7,
    ts_ms: 0,
    _frame: { sending_ts_ms: "soon", sid: "7", seq: 12.5 },
  })
  assert.deepEqual(odd.unknown.sort(), [
    "_frame.sending_ts_ms",
    "_frame.seq",
    "_frame.sid",
    "clock",
    "delta_fp",
    "market_id",
    "market_ticker",
    "price_dollars",
    "side",
    "ts_ms",
  ])
  // "00.2200" and "-0.00" are numbers, but a Decimal would give back "0.2200" and "0.00".
  const zeros = rowWith("book_changes", '"00.2200"')
  assert.deepEqual([zeros.price, zeros.delta], [null, null])
  const trade = rowWith("trades", "1234567890123456789012.0000")
  assert.deepEqual(
    [trade.yes_price, trade.no_price, trade.qty, trade.is_block],
    [null, null, null, null]
  )
  const levels = rowWith("book_full", '"more"')
  assert.deepEqual([levels.yes, levels.no], [[], []])
  const half = rowWith("perp_quotes", '"source":"made-up"')
  assert.deepEqual(
    [
      half.reference_price,
      half.reference_ts_ms,
      half.settlement_mark_price,
      half.funding_rate,
      half.funding_ts_ms,
    ],
    [null, null, null, null, null]
  )
})

test("an unknown field survives in extra and is named by lake_unknown", () => {
  const expected = {
    book_changes: ["_frame.shard", "new_tomorrow"],
    book_full: ["new_tomorrow"],
    trades: ["_frame.venue", "new_tomorrow"],
    quotes: ["new_tomorrow"],
    perp_changes: ["_frame.shard", "new_tomorrow"],
    perp_trades: ["new_tomorrow"],
    life: ["_frame.region", "new_tomorrow"],
    index_1s: ["new_tomorrow"],
    index_5hz: ["new_tomorrow", "source_ts_ms"],
  }
  for (const [table, names] of Object.entries(expected)) {
    const rows = rowsOf(table).filter((row) =>
      textOf(row).includes('"new_tomorrow"')
    )
    assert.ok(rows.length >= 1, table)
    assert.deepEqual([...rows[0].unknown].sort(), names, table)
  }
  const delta = rowWith("book_changes", '"shard":"x1"')
  assert.deepEqual(JSON.parse(delta.extra), {
    new_tomorrow: { depth: [1, 2.5, null], note: "café" },
    _frame: { shard: "x1" },
  })
  assert.equal(delta.price, "0.0800")
})

test("a frame as Kalshi documents it raises no alarm", () => {
  for (const table of TABLES) {
    const quiet = rowsOf(table).filter((row) => row.unknown.length === 0)
    assert.ok(quiet.length > 0, table)
  }
  for (const needle of ['"seq":3,', '"seq":4,'])
    assert.deepEqual(rowWith("book_changes", needle).unknown, [])
  assert.deepEqual(rowsOf("quotes")[0].unknown, [])
  assert.deepEqual(rowsOf("perp_quotes")[0].unknown, [])
  assert.deepEqual(rowsOf("perp_quotes")[1].unknown, [])
  assert.deepEqual(rowWith("perp_changes", '"last_update_reason"').unknown, [])
  assert.deepEqual(rowWith("perp_full", '"id":9').unknown, [])
  // The tape asks every book in full each hour, and the answer carries the command's id.
  const asked = rowWith("book_full", '"id":6')
  assert.deepEqual([asked.extra, asked.unknown], ['{"_frame":{"id":6}}', []])
  // Where `body` has the message, `extra` holds only what raises the alarm.
  for (const table of ["life", "index_1s", "index_5hz"]) {
    for (const row of rowsOf(table)) {
      assert.deepEqual(
        row.unknown,
        row.extra === "{}"
          ? []
          : Object.keys(exact(row.extra)).flatMap((name) =>
              name === "_frame"
                ? Object.keys(exact(row.extra)._frame).map(
                    (inner) => `_frame.${inner}`
                  )
                : [name]
            ),
        textOf(row)
      )
    }
  }
  assert.ok(rowsOf("notes").every((row) => row.extra === "{}"))
})

test("life and the indexes: a field that its column cannot hold is in extra and named", () => {
  const alarm = (table, needle) => {
    const row = rowWith(table, needle)
    assert.deepEqual(
      [...row.unknown].sort(),
      Object.keys(JSON.parse(row.extra))
        .flatMap((name) =>
          name === "_frame"
            ? Object.keys(JSON.parse(row.extra)._frame).map(
                (inner) => `_frame.${inner}`
              )
            : [name]
        )
        .sort()
    )
    // What is in `extra` is the frame's own field, whole.
    const frame = JSON.parse(textOf(row))
    const { _frame: around = {}, ...rest } = JSON.parse(row.extra)
    for (const [name, value] of Object.entries(rest))
      assert.deepEqual(value, frame.msg[name])
    for (const [name, value] of Object.entries(around))
      assert.deepEqual(value, frame[name])
    return [...row.unknown].sort()
  }
  const settled = rowWith("life", '"close_ts":1.5')
  assert.deepEqual(
    [
      settled.open_ts,
      settled.close_ts,
      settled.result,
      settled.settlement_value,
    ],
    [null, null, null, null]
  )
  assert.deepEqual(alarm("life", '"close_ts":1.5'), [
    "close_ts",
    "open_ts",
    "result",
    "settlement_value",
  ])
  assert.deepEqual(alarm("life", '"early"'), [
    "event_type",
    "market_ticker",
    "open_ts",
    "result",
    "settlement_value",
  ])
  assert.deepEqual(alarm("life", '"seq":17,"msg":"none"'), ["_frame.msg"])
  assert.equal(rowWith("life", '"event_ticker":5').event_ticker, null)
  assert.deepEqual(alarm("life", '"event_ticker":5'), ["additional_metadata"])
  assert.deepEqual(alarm("life", '"additional_metadata":null'), [
    "_frame.sending_ts_ms",
    "additional_metadata",
  ])
  // A corporate action: its ticker, type and time are read out of the object.
  assert.deepEqual(alarm("life", '"made-up-action"'), [])
  assert.deepEqual(alarm("life", '"made-up-action-2"'), ["corporate_action"])
  assert.deepEqual(alarm("life", '"made-up-action-3"'), ["market_ticker"])

  // The index. `value` is equal to the text's number, or NULL: never a cut one.
  const values = (table) =>
    rowsOf(table).map((row) => [row.value, [...row.unknown].sort()])
  assert.deepEqual(values("index_1s"), [
    ["123.45000000", []],
    ["123.50000000", ["new_tomorrow"]],
    [null, ["avg_60s_data", "data"]],
    ["0.00000001", []],
    [null, ["data"]], // "65000.123456789999": ten decimals
    [null, ["data"]], // "1.5e-9"
    ["65000.12000000", ["avg_60s_data", "last_60s_windowed_average_15min"]],
    ["7.00000000", ["_frame.sending_ts_ms", "data", "index_id", "received_at"]],
    ["7.00000000", []],
    [null, ["_frame.msg"]],
  ])
  assert.deepEqual(
    rowsOf("index_1s").map((row) => [row.avg_60s, row.avg_60s_15min]),
    [
      ["123.45000000", "123.46000000"],
      ["123.47000000", null],
      [null, null],
      ["65000.12340000", null],
      ["65000.12345678", null],
      ["0.00000000", null],
      [null, null], // a number where text is due, and nine decimals
      ["7.50000000", null],
      ["7.50000000", null],
      [null, null],
    ]
  )
  for (const row of rowsOf("index_1s")) alarm("index_1s", textOf(row))
  assert.deepEqual(values("index_5hz"), [
    ["123.45000000", []],
    ["123.40000000", ["new_tomorrow", "source_ts_ms"]],
    [null, ["value_usd"]], // "65000.123456789999"
    [null, ["value_usd"]], // "1.5e-9"
    [null, ["value_usd"]], // 68000.12, a number where text is due
  ])
  for (const row of rowsOf("index_5hz")) alarm("index_5hz", textOf(row))
})

test("life, the indexes and notes keep the whole message in body, byte for byte", () => {
  for (const table of ["life", "index_1s", "index_5hz"]) {
    for (const row of rowsOf(table)) assert.equal(row.body, textOf(row))
  }
  // They have no frame-back test, so the time that Kalshi sent a message at is checked here.
  for (const table of ["life", "index_1s", "index_5hz", "notes"]) {
    const sent = rowsOf(table)
      .filter((row) => row.event !== "lake: unreadable")
      .map((row) => [row.sent_ms, JSON.parse(textOf(row)).sending_ts_ms])
    for (const [column, field] of sent)
      assert.equal(column, Number.isInteger(field) ? String(field) : "0", table)
    assert.ok(
      sent.some(([column]) => column !== "0"),
      table
    )
  }
  const created = rowWith(
    "life",
    '"event_type":"created","price_level_structure"'
  )
  assert.ok(
    created.body.includes("caf\\u00e9") &&
      created.body.includes('"floor_strike":1.50')
  )
})

test("life: columns for what people ask first", () => {
  const pick = (row) => [
    row.kind,
    row.event_type,
    row.ticker,
    row.event_ticker,
    row.series,
    row.open_ts,
    row.close_ts,
    row.result,
    row.settlement_value,
    row.ts_ms,
  ]
  assert.deepEqual(
    pick(rowWith("life", '"event_type":"created","price_level_structure"')),
    [
      "market_lifecycle_v2",
      "created",
      "KXMADEUP-30JAN01-T1",
      "KXMADEUP-30JAN01",
      "KXMADEUP",
      "1893456000",
      "1893456900",
      null,
      null,
      "0",
    ]
  )
  assert.deepEqual(pick(rowWith("life", '"result":"yes"')).slice(7, 9), [
    "yes",
    "1.0000",
  ])
  assert.deepEqual(pick(rowWith("life", '"type":"event_lifecycle"')), [
    "event_lifecycle",
    null,
    "",
    "KXMADEUP-30JAN01",
    "KXMADEUP",
    null,
    null,
    null,
    null,
    "0",
  ])
  assert.deepEqual(
    pick(rowWith("life", '"type":"event_finalized"')).slice(0, 5),
    ["event_finalized", null, "", "KXMADEUP-30JAN01", "KXMADEUP"]
  )
  assert.deepEqual(
    pick(rowWith("life", '"type":"multivariate_market_lifecycle"')).slice(0, 5),
    [
      "multivariate_market_lifecycle",
      "created",
      "KXMVEMADEUP-30JAN01-M1",
      "KXMVEMADEUP-30JAN01",
      "KXMVEMADEUP",
    ]
  )
  assert.deepEqual(
    pick(rowWith("life", '"type":"cover_market_lifecycle"')).slice(0, 9),
    [
      "cover_market_lifecycle",
      "determined",
      "KXRFQMADEUP-00000N000000W-30JAN0106Z-12H-G0",
      null,
      "KXRFQMADEUP",
      null,
      null,
      "no",
      "0.0000",
    ]
  )
  // The margin exchange: what happens to a perpetual future is in `life` too.
  const perps = rowsOf("life").filter((row) =>
    row.src_key.includes("stream=perps/")
  )
  assert.deepEqual(
    perps.map((row) => [row.kind, row.event_type, row.ticker, row.ts_ms]),
    [
      ["market_lifecycle_v2", "deactivated", "KXMADEUPPERP", "0"],
      ["indicative_opening_price", null, "KXMADEUPPERP", "1893456000131"],
      ["auction", null, "KXMADEUPPERP", "1893456000133"],
      ["exchange_status", null, "", "1893456000135"],
      [
        "corporate_actions_delta",
        "stock_split",
        "KXMADEUPPERP",
        "1893456000137",
      ],
      ["market_lifecycle_v2", "activated", "KXMADEUPPERP", "0"],
      ["corporate_actions_delta", "stock_split", "", "0"],
      ["corporate_actions_delta", "stock_split", "", "0"],
    ]
  )
  // Forms that no column can hold leave the column empty. `body` has them.
  const odd = rowWith("life", '"early"')
  assert.deepEqual(pick(odd).slice(1, 9), [
    null,
    "",
    null,
    "",
    null,
    null,
    null,
    null,
  ])
})

test("the indexes: value, the source time and the averages", () => {
  const pick = (row) => [
    row.index_id,
    row.value,
    row.source_ts_ms,
    row.avg_60s,
    row.avg_60s_15min,
    row.ts_ms,
    row.sent_ms,
  ]
  assert.deepEqual(pick(rowsOf("index_1s")[0]), [
    "MADEUP_RTI",
    "123.45000000",
    "1893456000080",
    "123.45000000",
    "123.46000000",
    "1893456000081",
    "1893456000082",
  ])
  assert.deepEqual(pick(rowsOf("index_1s")[1]).slice(3, 5), [
    "123.47000000",
    null,
  ])
  assert.deepEqual(pick(rowsOf("index_1s")[2]), [
    "MADEUP_RTI",
    null,
    null,
    null,
    null,
    "0",
    "0",
  ])
  assert.deepEqual(pick(rowsOf("index_5hz")[0]), [
    "MADEUP_RTI",
    "123.45000000",
    "1893456000091",
    null,
    null,
    "1893456000092",
    "1893456000093",
  ])
  assert.deepEqual(pick(rowsOf("index_5hz")[1]).slice(1, 3), [
    "123.40000000",
    null,
  ])
})

test("notes: the recorder's own lines and every answer to a command, with the stream", () => {
  const events = (stream) =>
    rowsOf("notes")
      .filter((row) => row.stream === stream)
      .map((row) => row.event)
  assert.deepEqual(events("books-00"), [
    "connected",
    "subscribed",
    "gap",
    "error",
    "refused",
    "ok",
    "unsubscribed",
    "ok",
    "lake: unknown type",
    "unreadable",
    "disconnected",
    "lake: unreadable",
    "lake: unreadable",
    "lake: unreadable",
    "lake: unreadable",
    "lake: unreadable",
    "lake: unreadable",
    "lake: unreadable",
    "lake: unreadable",
    "lake: unreadable",
    "lake: unreadable",
    "stopped",
  ])
  assert.deepEqual(events("index"), ["cfbenchmarks_value_indexlist"])
  assert.deepEqual(events("index-5hz"), ["cfbenchmarks_value_5hz_indexlist"])
  assert.deepEqual(events("life"), ["subscribed", "lake: unknown type"])
  // A trade in the stream of the tickers: the stream decides, so it is news.
  assert.deepEqual(events("ticker"), ["lake: unknown type"])
  assert.deepEqual(events("perps"), ["lake: unknown type"])
  assert.deepEqual(events("trades"), [
    "connected",
    "stopped",
    ...Array(7).fill("lake: inexact number"),
  ])
  const gap = rowWith("notes", '"event":"gap"')
  assert.equal(
    gap.body,
    '{"type":"tape","event":"gap","sid":7,"seq":9,"missing":2}'
  )
  assert.deepEqual(
    [gap.node, gap.ts_ms, gap.sent_ms, gap.extra],
    ["a", "0", "0", "{}"]
  )
  assert.equal(rowWith("notes", '"type":"error"').sent_ms, "1893456000010")
})

test("an unknown message type survives in notes, whole", () => {
  for (const type of ["book_weather", "life_weather", "perp_weather"]) {
    const row = rowWith("notes", `"type":"${type}"`)
    assert.equal(row.event, "lake: unknown type")
    assert.equal(row.body, textOf(row))
    assert.deepEqual(JSON.parse(row.body).msg.sky, "clear")
  }
})

test("a line that cannot be read lands in notes with its text", () => {
  const unreadable = rowsOf("notes").filter(
    (row) => row.event === "lake: unreadable"
  )
  const texts = unreadable.map((row) => row.body)
  for (const row of unreadable) {
    // The whole line, the time in front included: nobody knows which part of it is wrong.
    assert.equal(row.body, lineOf.get(`${row.src_key}:${row.src_line}`).line)
    assert.equal(row.extra, "{}")
  }
  const has = (needle) =>
    assert.ok(
      texts.some((text) => text.includes(needle)),
      needle
    )
  has("this is not JSON")
  has('"market_ticker":"KXMADEUP-30JAN') // cut in the middle, as the last line of a `.cut.tsv.zst`
  has("[1,2,3]")
  has('{"sid":7}') // no type
  has('"sid":7,"sid":8') // a name twice: which one counts?
  has('"clock":1,"clock":2')
  has('"_frame":1') // would be taken for the fields around `msg`
  has("no tab at all")
  has("not-a-time\t")
  assert.ok(texts.includes('\t{"type":"tape","event":"stopped"}'))
  assert.equal(unreadable.length, 10)
})
