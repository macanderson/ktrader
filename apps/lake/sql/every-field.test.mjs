// Breaks one field at a time. `convert.test.mjs` has frames as Kalshi sends them; here the test
// makes, for each field of each table, frames in which that field alone has a form that its
// column cannot hold, and one frame for each type in each stream. A `.sql` file that calls a
// field held when it is not (so that the field is in no column and not in `extra`) fails here.
//
// Run: as `convert.test.mjs`. Parts: 1 the frames, 2 ClickHouse, 3 the tests.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib"
import {
  BACK,
  TABLES,
  clickhouse,
  convert,
  exact,
  frameOf,
} from "./testing.mjs"

// 1 The frames. `FULL` has one frame for each table, with a value for every column.

const ticker = "KXMADEUP-30JAN01-T1"
const market_id = "11111111-1111-4111-8111-111111111111"
const around = { sid: 7, seq: 3, sending_ts_ms: 1893456000009 }
const ts_ms = 1893456000007
const mark = (price) => ({ price, ts_ms: 1893456000001 })

const FULL = {
  book_changes: {
    stream: "books-00",
    frame: {
      type: "orderbook_delta",
      ...around,
      msg: {
        market_ticker: ticker,
        market_id,
        side: "yes",
        price_dollars: "0.2200",
        delta_fp: "-12.50",
        clock: 101,
        ts_ms,
      },
    },
  },
  book_full: {
    stream: "books-00",
    frame: {
      type: "orderbook_snapshot",
      ...around,
      msg: {
        market_ticker: ticker,
        market_id,
        yes_dollars_fp: [
          ["0.0800", "300.00"],
          ["0.2200", "333.00"],
        ],
        no_dollars_fp: [["0.5400", "20.00"]],
        clock: 100,
        ts_ms,
      },
    },
  },
  trades: {
    stream: "trades",
    frame: {
      type: "trade",
      ...around,
      msg: {
        market_ticker: ticker,
        trade_id: "aaaaaaaa",
        yes_price_dollars: "0.3600",
        no_price_dollars: "0.6400",
        count_fp: "136.00",
        taker_side: "no",
        taker_outcome_side: "yes",
        taker_book_side: "ask",
        is_block_trade: true,
        ts_ms,
      },
    },
  },
  quotes: {
    stream: "ticker",
    frame: {
      type: "ticker",
      sending_ts_ms: around.sending_ts_ms,
      msg: {
        market_ticker: ticker,
        market_id,
        price_dollars: "0.4800",
        yes_bid_dollars: "0.4500",
        yes_ask_dollars: "0.5300",
        yes_bid_size_fp: "300.00",
        yes_ask_size_fp: "150.00",
        last_trade_size_fp: "2.00",
        volume_fp: "33896.00",
        open_interest_fp: "20422.00",
        dollar_volume: 16948,
        dollar_open_interest: 10211,
        ts_ms,
      },
    },
  },
  perp_changes: {
    stream: "perps-books",
    frame: {
      type: "orderbook_delta",
      ...around,
      msg: {
        market_ticker: ticker,
        market_id,
        side: "bid",
        price: "101.0000",
        delta: "-1.00",
        clock: 5,
        ts_ms,
      },
    },
  },
  perp_full: {
    stream: "perps-books",
    frame: {
      type: "orderbook_snapshot",
      ...around,
      msg: {
        market_ticker: ticker,
        market_id,
        bid: [["101.0000", "10.00"]],
        ask: [["101.5000", "4.00"]],
        clock: 6,
        ts_ms,
      },
    },
  },
  perp_trades: {
    stream: "perps",
    frame: {
      type: "trade",
      ...around,
      msg: {
        market_ticker: ticker,
        trade_id: "bbbbbbbb",
        price: "101.2500",
        count: "3.00",
        taker_side: "ask",
        is_block_trade: true,
        ts_ms,
      },
    },
  },
  perp_quotes: {
    stream: "perps",
    frame: {
      type: "ticker",
      sending_ts_ms: around.sending_ts_ms,
      msg: {
        market_ticker: ticker,
        price: "101.1000",
        bid: "101.0000",
        ask: "101.3000",
        bid_size_fp: "10.00",
        ask_size_fp: "4.00",
        last_trade_size_fp: "1.50",
        volume: "1200.00",
        volume_notional_value_dollars: "121500.000001",
        volume_24h: "900.00",
        volume_24h_notional_value_dollars: "91000.000002",
        open_interest: "50.00",
        open_interest_notional_value_dollars: "5060.000003",
        reference_price: mark("101.2000"),
        settlement_mark_price: mark("101.2100"),
        liquidation_mark_price: mark("101.2200"),
        funding_rate: {
          rate: 0.000125,
          next_funding_time_ms: 1893459600000,
          ts_ms: 1893456000002,
        },
        ts_ms,
      },
    },
  },
  life: {
    stream: "life",
    frame: {
      type: "market_lifecycle_v2",
      ...around,
      msg: {
        market_ticker: ticker,
        event_type: "determined",
        event_ticker: "KXMADEUP-30JAN01",
        series_ticker: "KXOTHERNAME",
        open_ts: 1893456000,
        close_ts: 1893456900,
        result: "yes",
        settlement_value: "1.0000",
        additional_metadata: { event_ticker: "KXMADEUP-30JAN01", title: "x" },
        ts_ms,
      },
    },
  },
  index_1s: {
    stream: "index",
    frame: {
      type: "cfbenchmarks_value",
      ...around,
      msg: {
        index_id: "MADEUP_RTI",
        received_at: ts_ms,
        data: '{"time":1893456000080,"value":"123.45"}',
        avg_60s_data: { value: "123.46" },
        last_60s_windowed_average_15min: { value: "123.47" },
      },
    },
  },
  index_5hz: {
    stream: "index-5hz",
    frame: {
      type: "cfbenchmarks_value_5hz",
      ...around,
      msg: {
        index_id: "MADEUP_RTI",
        received_at: ts_ms,
        source_ts_ms: 1893456000091,
        value_usd: "123.45",
        data: "{}",
      },
    },
  },
}

// The fields that no column holds and that raise no alarm: `lake_unknown` in frames.sql.
const EXPECTED = {
  book_changes: ["ts", "client_order_id", "subaccount"],
  book_full: ["_frame.id"],
  trades: ["ts"],
  quotes: ["ts", "time", "_frame.sid", "_frame.seq"],
  perp_changes: [
    "ts",
    "last_update_reason",
    "client_order_id",
    "subaccount",
    "subaccount_type",
  ],
  perp_full: ["_frame.id"],
  perp_trades: [],
  perp_quotes: ["time", "_frame.sid", "_frame.seq"],
}

// The fields of `life` that are in `body` alone: `in_body` in life.sql.
const IN_BODY =
  `exchange_index determination_ts settled_ts is_deactivated price_level_structure
  price_ranges title subtitle collateral_return_type strike_date strike_period strike_type
  floor_strike cap_strike custom_strike yes_sub_title no_sub_title milestone_id last_updated_ts_us
  milestone fee_type_override fee_multiplier_override finalized_ts is_pre_open pre_open
  indicative_opening_price price count instrument_type exchange_active trading_active`
    .split(/\s+/)
    .filter(Boolean)

// Which table takes which type of which stream: the table of README.md. All else is `notes`.
const LIFE = [
  "market_lifecycle_v2",
  "multivariate_market_lifecycle",
  "cover_market_lifecycle",
  "event_lifecycle",
  "milestone_updated",
  "event_fee_update",
  "event_finalized",
]
const PERPS_LIFE = [
  "market_lifecycle_v2",
  "indicative_opening_price",
  "auction",
  "exchange_status",
  "corporate_actions_delta",
]
const toLife = (types) => Object.fromEntries(types.map((t) => [t, "life"]))
const books = {
  orderbook_delta: "book_changes",
  orderbook_snapshot: "book_full",
}
const ROUTES = {
  "books-00": books,
  "books-made-up": books,
  trades: { trade: "trades" },
  ticker: { ticker: "quotes" },
  life: toLife(LIFE),
  "life-combos": toLife(LIFE),
  "life-cover": toLife(LIFE),
  index: { cfbenchmarks_value: "index_1s" },
  "index-5hz": { cfbenchmarks_value_5hz: "index_5hz" },
  "perps-books": {
    orderbook_delta: "perp_changes",
    orderbook_snapshot: "perp_full",
  },
  perps: {
    trade: "perp_trades",
    ticker: "perp_quotes",
    ...toLife(PERPS_LIFE),
  },
  // Streams that feed no table, some with a name close to one that does.
  books: {},
  "trades-2": {},
  tickers: {},
  "life-made-up": {},
  "index-1hz": {},
  "perps-made-up": {},
  pyth: {},
}
const ANSWERS = [
  "subscribed",
  "unsubscribed",
  "ok",
  "error",
  "cfbenchmarks_value_indexlist",
  "cfbenchmarks_value_5hz_indexlist",
]
const TYPES = [
  ...new Set(Object.values(ROUTES).flatMap((types) => Object.keys(types))),
  ...ANSWERS,
  "made_up_type",
]

/** Values that the column of a field with this value cannot hold. */
function wrong(value) {
  if (typeof value === "number")
    return [null, String(value), value + 0.5, [value], {}]
  if (typeof value === "boolean") return [null, 1, String(value)]
  if (Array.isArray(value))
    return [
      null,
      "none",
      [],
      value.slice(0, 1).map(([price, size]) => [price.slice(0, -1), size]),
      value.map((level) => [...level, "more"]),
    ]
  if (typeof value === "object") {
    const wrongs = [null, "none", {}, { ...value, made_up: "0.0100" }]
    for (const [name, inner] of Object.entries(value)) {
      wrongs.push(
        Object.fromEntries(Object.entries(value).filter(([n]) => n !== name))
      )
      // A rate of 5e-1 is a number that its column holds.
      for (const bad of wrong(inner))
        if (!(name === "rate" && typeof bad === "number"))
          wrongs.push({ ...value, [name]: bad })
    }
    return wrongs
  }
  const decimal = /^-?\d+\.(\d+)$/.test(value)
  return decimal
    ? [null, Number(value), `${value}1`, value.slice(0, -1), "", "much"]
    : [null, 7, [value], { value }]
}

/** What each frame is made for is said beside it, and its row is looked up by `at`. */
const cases = []
const add = (stream, frame, about = {}) => {
  const made = { stream, ...about }
  made.text = typeof frame === "string" ? frame : JSON.stringify(frame)
  cases.push(made)
  return made
}
const withField = (frame, name, value) =>
  name.startsWith("_frame.")
    ? { ...frame, [name.slice("_frame.".length)]: value }
    : { ...frame, msg: { ...frame.msg, [name]: value } }

for (const [table, { stream, frame }] of Object.entries(FULL))
  add(stream, frame, { full: table })

for (const [table, how] of Object.entries(BACK)) {
  const { stream, frame } = FULL[table]
  const names = [
    ...Object.keys(how.msg),
    "ts_ms",
    ...["sending_ts_ms", ...Object.keys(how.frame)].map((n) => `_frame.${n}`),
  ]
  for (const name of names) {
    const value = name.startsWith("_frame.")
      ? frame[name.slice("_frame.".length)]
      : frame.msg[name]
    for (const bad of wrong(value))
      add(stream, withField(frame, name, bad), { broken: table, name })
  }
  for (const bad of [null, "none", [], {}])
    add(stream, { ...frame, msg: bad }, { noMsg: table })
  for (const name of EXPECTED[table])
    for (const value of ["x", 5])
      add(stream, withField(frame, name, value), { expected: table, name })
  // A name that is expected in `msg` is news around it, and the other way round.
  for (const name of [...EXPECTED[table], "_frame.made_up", "made_up"]) {
    const other = name.startsWith("_frame.") ? name.slice(7) : `_frame.${name}`
    if (!EXPECTED[table].includes(other) && !names.includes(other))
      add(stream, withField(frame, other, "x"), { news: table, name: other })
  }
}

// A perpetual that nobody sells. Its `bid` of that number would be news.
const NO_SELLER = "922337203685477.5807"
for (const name of ["ask", "bid"])
  add(
    FULL.perp_quotes.stream,
    withField(FULL.perp_quotes.frame, name, NO_SELLER),
    { noSeller: name }
  )

// The tables with `body`: which field breaks what. A `name` is the field that the alarm names.
const bodied = (table, name, values) => {
  const { stream, frame } = FULL[table]
  for (const value of values)
    add(stream, withField(frame, name, value), { alarm: table, name })
}
for (const [table, { frame }] of Object.entries(FULL)) {
  if (table in BACK) continue
  bodied(table, "_frame.sending_ts_ms", wrong(around.sending_ts_ms))
  bodied(table, "_frame.msg", [null, "none", [], {}])
  bodied(table, "made_up", ["x", 5, null])
  bodied(table, "_frame.made_up", ["x", 5, null])
  for (const [name, value] of Object.entries(frame.msg))
    if (typeof value !== "object" && name !== "data" && name !== "value_usd")
      bodied(table, name, wrong(value))
}
bodied("life", "additional_metadata", [null, "x", { event_ticker: 5 }])
bodied("index_5hz", "value_usd", [
  null,
  123.45,
  "1.1234567890123456789",
  "1e2",
  "",
  "x",
])
const wrongValue = [null, 123.45, "1.1234567890123456789", "1e2", ""]
bodied("index_1s", "data", [
  null,
  "",
  "not JSON",
  { value: "1.5" },
  '{"time":1893456000080}',
  '{"time":"1893456000080","value":"123.45"}',
  ...wrongValue.map((value) => JSON.stringify({ time: 1, value })),
])
for (const name of ["avg_60s_data", "last_60s_windowed_average_15min"])
  bodied("index_1s", name, [
    null,
    "123.46",
    {},
    ...wrongValue.map((value) => ({ value })),
  ])
// A number that no row could give back stays with its table where `body` has it.
for (const [table, { stream, frame }] of Object.entries(FULL))
  if (!(table in BACK))
    add(
      stream,
      JSON.stringify(frame).replace('"msg":{', '"msg":{"made_up":1e-400,'),
      { inexact: table }
    )
for (const name of IN_BODY)
  for (const value of ["x", 5, null, { deep: [1] }])
    add("life", withField(FULL.life.frame, name, value), { inBody: name })
const action = {
  market_ticker: "KXMADEUPPERP",
  type: "stock_split",
  ts_ms: 1893456000137,
  ratio: "2",
}
const actionFrame = (corporate_action, msg = {}) => ({
  type: "corporate_actions_delta",
  sid: 1,
  msg: { corporate_action, ...msg },
})
add("perps", actionFrame(action), { action: [] })
for (const name of ["market_ticker", "type", "ts_ms"])
  for (const bad of wrong(action[name]))
    add("perps", actionFrame({ ...action, [name]: bad }), {
      action: ["corporate_action"],
    })
for (const bad of [null, "x", [], {}])
  add("perps", actionFrame(bad), { action: ["corporate_action"] })
// Beside an action, the columns are the action's and the message's own field is in none.
for (const name of ["market_ticker", "event_type"])
  add("perps", actionFrame(action, { [name]: "KXMADEUP2PERP" }), {
    action: [name],
  })
add("perps", actionFrame(action, { ts_ms: 5 }), { action: ["ts_ms"] })

for (const [stream, types] of Object.entries(ROUTES))
  for (const type of TYPES)
    add(
      stream,
      { type, sid: 1, msg: { made_up: 1 } },
      { type, goesTo: types[type] ?? "notes" }
    )

// Numbers as a source could write them, by a fixed rule: digits of every length, a point
// anywhere in them, and exponents on both sides of 64 bits and of a double's range.
const ODD =
  `1e19 -1e19 1e20 1.0e20 123e18 1.5e20 999999999999999999999 1e21 1e22 -1e22
  1.8446744073709551e19 1.8446744073709552e19 -9.223372036854775808e18 -9223372036854775809
  9007199254740993.0 12345678901234567890.0 1e308 1e-308 4e-324 1e-400 0e0 0e400 -0e5 -0.0 -0
  1.10 1E+3 100e-2 0.1e1 18446744073709551615 18446744073709551616`.split(/\s+/)
let state = 20300101
const next = (below) => {
  state = (state * 48271) % 2147483647
  return state % below
}
while (ODD.length < 700) {
  let digits = String(1 + next(9))
  for (let more = next(22); more > 0; more--) digits += next(3) ? next(10) : 0
  const point = next(digits.length)
  const number =
    point === 0 ? digits : `${digits.slice(0, point)}.${digits.slice(point)}`
  const power = next(2) ? `e${next(50) - 25}` : ""
  ODD.push(`${next(3) ? "" : "-"}${number}${power}`)
}
for (const number of ODD) {
  const text = JSON.stringify(FULL.trades.frame)
  for (const place of [number, `[1,${number}]`, `{"deep":{"n":${number}}}`])
    add("trades", text.replace('"msg":{', `"msg":{"made_up":${place},`), {
      number,
    })
  add("trades", text.replace("{", `{"made_up":${number},`), { number })
  const rate = JSON.stringify(FULL.perp_quotes.frame)
  add("perps", rate.replace("0.000125", number), { rate: number })
}

// 2 ClickHouse: one file for each stream, one frame on each line.

const at = new Map()
for (const made of cases) {
  const key = `tape/v1/node=a/date=2030-01-01/hour=00/stream=${made.stream}/1.tsv`
  if (!at.has(key)) at.set(key, [])
  at.get(key).push(made)
}
const folder = mkdtempSync(join(tmpdir(), "lake-fields-"))
let converted
try {
  for (const [key, list] of at) {
    mkdirSync(join(folder, key, ".."), { recursive: true })
    writeFileSync(
      join(folder, key),
      list
        .map(({ text }, i) => `${1893456000000000001n + BigInt(i)}\t${text}\n`)
        .join("")
    )
  }
  converted = convert(folder)
} finally {
  rmSync(folder, { recursive: true, force: true })
}
for (const table of TABLES)
  for (const row of converted[table].rows) {
    const made = at.get(row.src_key)[row.src_line - 1]
    assert.ok(!made.row, `two rows of ${made.text}`)
    Object.assign(made, { row, table })
  }

const fullRow = (table) => cases.find((made) => made.full === table).row
/** The columns of a row, without those that say where it came from and without `skip`. */
const columnsOf = (row, skip = []) =>
  Object.fromEntries(
    Object.entries(row).filter(
      ([name]) =>
        !["recv_ns", "src_line", "extra", "unknown", "body", ...skip].includes(
          name
        )
    )
  )
/** The columns that hold `name` of `table`: null, '', [] or 0 when it is broken. */
function columnsFor(table, name) {
  if (name === "ts_ms") return ["ts_ms"]
  if (name === "_frame.sending_ts_ms") return ["sent_ms"]
  const how = name.startsWith("_frame.")
    ? BACK[table].frame[name.slice(7)]
    : BACK[table].msg[name]
  const inner = how.fields ? Object.values(how.fields) : [how]
  return inner.map((column) => column.column ?? column)
}

// 3 The tests.

test("every frame is one row", () => {
  for (const { row, text } of cases) assert.ok(row, text)
})

test("a frame with every field fills every column and raises no alarm", () => {
  for (const made of cases.filter(({ full }) => full)) {
    assert.equal(made.table, made.full)
    assert.deepEqual(made.row.unknown, [], made.full)
    for (const [name, value] of Object.entries(columnsOf(made.row))) {
      if (made.full === "index_5hz" && name.startsWith("avg_60s")) continue
      assert.ok(
        value !== null && value !== "" && value !== "0" && value.length !== 0,
        `${made.full}.${name}`
      )
    }
    if (made.full in BACK)
      assert.deepEqual(frameOf(made.full, made.row), JSON.parse(made.text))
  }
})

for (const table of Object.keys(BACK))
  test(`${table}: a field that its column cannot hold is whole in extra and named, each field`, () => {
    const broken = cases.filter((made) => made.broken === table)
    assert.ok(broken.length > 20)
    for (const { row, name, text, ...made } of broken) {
      assert.equal(made.table, table, text)
      assert.deepEqual(frameOf(table, row), JSON.parse(text), text)
      // `sid` and `seq` of a table that has no column for them are not in `BACK`.
      assert.deepEqual(row.unknown, [name], text)
      const columns = columnsFor(table, name)
      assert.deepEqual(
        columnsOf(row, columns),
        columnsOf(fullRow(table), columns),
        text
      )
      for (const column of columns)
        assert.ok(
          [null, "", "0"].includes(row[column]) || row[column].length === 0,
          text
        )
    }
  })

test("a perpetual that nobody sells has no ask, and no alarm", () => {
  const made = cases.filter(({ noSeller }) => noSeller)
  assert.deepEqual(
    made.map(({ noSeller, row }) => [noSeller, row[noSeller], row.unknown]),
    [
      ["ask", null, []],
      ["bid", null, ["bid"]],
    ]
  )
  for (const { row, text } of made)
    assert.deepEqual(frameOf("perp_quotes", row), JSON.parse(text))
})

test("a msg that is no object with fields stays whole around the frame", () => {
  for (const { row, table, text, noMsg } of cases) {
    if (!noMsg) continue
    assert.equal(table, noMsg, text)
    assert.deepEqual(frameOf(table, row), JSON.parse(text), text)
    assert.deepEqual(row.unknown, ["_frame.msg"], text)
  }
})

test("the alarm is silent for a field that is expected, and only where it is expected", () => {
  for (const { row, text, ...made } of cases) {
    const table = made.expected ?? made.news
    if (!table) continue
    assert.equal(made.table, table, text)
    assert.deepEqual(frameOf(table, row), JSON.parse(text), text)
    assert.deepEqual(row.unknown, made.news ? [made.name] : [], text)
    assert.deepEqual(columnsOf(row), columnsOf(fullRow(table)), text)
  }
})

test("life and the indexes: the alarm names the one field that its column cannot hold", () => {
  const alarms = cases.filter(({ alarm }) => alarm)
  for (const { row, text, name, ...made } of alarms) {
    assert.equal(made.table, made.alarm, text)
    assert.deepEqual(row.unknown, [name], text)
    assert.equal(row.body, text)
    const extra = JSON.parse(row.extra)
    const frame = JSON.parse(text)
    assert.deepEqual(
      extra,
      name.startsWith("_frame.")
        ? { _frame: { [name.slice(7)]: frame[name.slice(7)] } }
        : { [name]: frame.msg[name] },
      text
    )
  }
})

test("life and the indexes keep a frame with an inexact number: body has it", () => {
  const made = cases.filter(({ inexact }) => inexact)
  assert.equal(made.length, 3)
  for (const { row, table, text, inexact } of made) {
    assert.deepEqual([table, row.body], [inexact, text])
    assert.deepEqual(row.unknown, ["made_up"])
  }
})

test("life: a field that Kalshi documents and that has no column is in body alone", () => {
  for (const { row, text, inBody } of cases) {
    if (!inBody) continue
    assert.deepEqual([row.extra, row.body], ["{}", text])
    assert.deepEqual(columnsOf(row), columnsOf(fullRow("life")), text)
  }
  // `series` is Kalshi's `series_ticker`, and the ticker's first part only without one.
  assert.equal(fullRow("life").series, "KXOTHERNAME")
})

test("life: a corporate action is held only when its columns hold its parts", () => {
  for (const { row, text, action: named, ...made } of cases) {
    if (!named) continue
    assert.equal(made.table, "life", text)
    assert.deepEqual(row.unknown, named, text)
  }
})

test("a stream feeds only its own tables, and every other type in it is news", () => {
  for (const { row, text, type, goesTo, stream, ...made } of cases) {
    if (!goesTo) continue
    assert.equal(made.table, goesTo, `${stream}: ${text}`)
    if (goesTo !== "notes") continue
    assert.deepEqual(
      [row.event, row.stream, row.body],
      [ANSWERS.includes(type) ? type : "lake: unknown type", stream, text]
    )
  }
})

test("a number comes back from extra as the same number, or its frame is whole in notes", () => {
  const numbers = cases.filter(({ number }) => number)
  let kept = 0
  for (const { row, table, text } of numbers) {
    if (table === "notes") {
      assert.equal(row.event, "lake: inexact number", text)
      assert.equal(row.body, text)
      continue
    }
    kept += 1
    assert.equal(table, "trades")
    const { msg, ...frame } = exact(text)
    const { _frame, ...extra } = exact(row.extra)
    assert.deepEqual(
      _frame?.made_up ?? extra.made_up,
      frame.made_up ?? msg.made_up,
      text
    )
  }
  assert.ok(kept > numbers.length / 4, `${kept} of ${numbers.length}`)
  const tablesOf = (wanted) => [
    ...new Set(
      numbers.filter((made) => made.number === wanted).map(({ table }) => table)
    ),
  ]
  for (const wanted of ["1e19", "1e21", "1e22", "0e0", "1E+3", "1.10", "1e308"])
    assert.deepEqual(tablesOf(wanted), ["trades"], wanted)
  // ClickHouse writes these out as more than 64 bits of digits, and reads those as a text.
  for (const wanted of ["1e20", "-1e19", "1.8446744073709552e19", "123e18"])
    assert.deepEqual(tablesOf(wanted), ["notes"], wanted)
})

test("a funding rate is in its column only when a double holds it", () => {
  const rates = cases.filter(({ rate }) => rate)
  const columnOf = (text) => {
    const { row, table } = rates.find(({ rate }) => rate === text)
    return table === "perp_quotes" ? row.funding_rate : table
  }
  let whole = 0
  for (const { row, table, text, rate } of rates) {
    if (table === "notes") {
      assert.equal(row.body, text)
      continue
    }
    if (row.funding_rate === null) {
      whole += 1
      assert.deepEqual(row.unknown, ["funding_rate"], text)
      assert.deepEqual(
        exact(row.extra).funding_rate,
        exact(text).msg.funding_rate,
        text
      )
      continue
    }
    // The shortest text of the double has to be the text's own number.
    assert.deepEqual(exact(JSON.stringify(row.funding_rate)), exact(rate), text)
    assert.deepEqual(row.unknown, [], text)
  }
  assert.ok(whole > 0)
  assert.equal(columnOf("1.10"), 1.1)
  assert.equal(columnOf("18446744073709551615"), null)
})

test("a file left by a crash: ClickHouse refuses it, and its decompressed text reads to the cut", () => {
  // README.md, "How to run it", tells the loader to decompress such a file by itself. When this
  // test fails because ClickHouse reads the file, that step can go.
  const own = mkdtempSync(join(tmpdir(), "lake-cut-"))
  try {
    let text = ""
    for (let i = 0; i < 60000; i++)
      text += `${1893456000000000000n + BigInt(i)}\t{"type":"trade","sid":${i},"msg":{"n":${next(1e9)}}}\n\n`
    const packed = zstdCompressSync(text)
    writeFileSync(
      join(own, "x.cut.tsv.zst"),
      packed.subarray(0, Math.floor((packed.length * 2) / 3))
    )
    const count = (name) =>
      spawnSync(
        clickhouse,
        [
          "local",
          "--path",
          join(own, "state"),
          "--query",
          `SELECT count() FROM file('${own}/${name}', 'LineAsString') WHERE line != ''`,
        ],
        { encoding: "utf8" }
      )
    const refused = count("x.cut.tsv.zst")
    assert.notEqual(refused.status, 0)
    assert.match(refused.stderr, /ZSTD stream is truncated/)
    // Without the flush Node 26 refuses a file that ends in the middle, as ClickHouse does.
    const read = zstdDecompressSync(
      packed.subarray(0, Math.floor((packed.length * 2) / 3)),
      { finishFlush: constants.ZSTD_e_flush }
    ).toString("latin1")
    assert.ok(read.length > 0 && text.startsWith(read))
    writeFileSync(join(own, "x.tsv"), read)
    const rows = Number(count("x.tsv").stdout)
    assert.equal(rows, read.split("\n").filter(Boolean).length)
    assert.ok(rows > 10000 && rows < 60000, String(rows))
  } finally {
    rmSync(own, { recursive: true, force: true })
  }
})
