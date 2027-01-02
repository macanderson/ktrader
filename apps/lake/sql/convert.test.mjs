// Proves the conversion of S1: every made-up frame of ../testdata goes through the SQL of this
// folder and comes back from its row, field by field, `extra` included. `every-field.test.mjs`
// makes its own frames and breaks each field of each table once.
//
// Run: node --test "apps/lake/sql/*.test.mjs", with the ClickHouse of `clickhouse-version.txt`
// on the path or named in CLICKHOUSE.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  BACK,
  COLUMNS,
  COMMON,
  TABLES,
  convert,
  exact,
  frameOf,
  rawLines,
  testdata,
} from "./testing.mjs"

const converted = convert(testdata)
const lines = rawLines(testdata)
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
    ["123.450000000000000000", []],
    ["123.500000000000000000", ["new_tomorrow"]],
    [null, ["avg_60s_data", "data"]],
    ["0.000000010000000000", []],
    ["65000.123456789999000000", []], // more decimals than the index of PEPE
    [null, ["data"]], // "1.5e-9"
    ["65000.120000000000000000", ["avg_60s_data"]],
    [
      "7.000000000000000000",
      ["_frame.sending_ts_ms", "data", "index_id", "received_at"],
    ],
    ["7.000000000000000000", []],
    [null, ["_frame.msg"]],
  ])
  assert.deepEqual(
    rowsOf("index_1s").map((row) => [row.avg_60s, row.avg_60s_15min]),
    [
      ["123.450000000000000000", "123.460000000000000000"],
      ["123.470000000000000000", null],
      [null, null],
      ["65000.123400000000000000", null],
      ["65000.123456780000000000", null],
      ["0.000000000000000000", null],
      [null, "65000.123456789000000000"], // a number where text is due
      ["7.500000000000000000", null],
      ["7.500000000000000000", null],
      [null, null],
    ]
  )
  for (const row of rowsOf("index_1s")) alarm("index_1s", textOf(row))
  assert.deepEqual(values("index_5hz"), [
    ["123.450000000000000000", []],
    ["123.400000000000000000", ["new_tomorrow", "source_ts_ms"]],
    ["65000.123456789999000000", []],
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
    "123.450000000000000000",
    "1893456000080",
    "123.450000000000000000",
    "123.460000000000000000",
    "1893456000081",
    "1893456000082",
  ])
  assert.deepEqual(pick(rowsOf("index_1s")[1]).slice(3, 5), [
    "123.470000000000000000",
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
    "123.450000000000000000",
    "1893456000091",
    null,
    null,
    "1893456000092",
    "1893456000093",
  ])
  assert.deepEqual(pick(rowsOf("index_5hz")[1]).slice(1, 3), [
    "123.400000000000000000",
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
