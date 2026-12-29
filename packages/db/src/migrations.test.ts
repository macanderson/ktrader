/** What the migrations do to a database that is in use, and what it refuses from then on. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { deploy } from "../scripts/migrate"
import { appliedMigrations, ensureSchema, sqlState } from "./client"
import { MIGRATIONS } from "./migrations"
import { openTestDatabase, type TestDatabase } from "./testing/database"

type Row = Record<string, string>
const TS = "'2026-12-28T13:15:00Z'"

/** One row for each table with a rule, as SQL. A row comes after those it points at. */
const ROWS = {
  users: { id: "'a'", role: "'member'" },
  bot_runs: {
    user_id: "'a'",
    id: "'run'",
    mode: "'paper'",
    plan: "'{}'",
    limits: "'{}'",
    started_ts: TS,
    updated_ts: TS,
    stop_reason: "null",
    pnl: "-5",
    fees: "0",
  },
  bot_orders: {
    user_id: "'a'",
    run_id: "'run'",
    client_id: "'order'",
    ticker: "'T'",
    book: "'bid'",
    price: "5600",
    qty: "300",
    tif: "'gtc'",
    post_only: "true",
    reduce_only: "false",
    reason: "''",
    status: "'filled'",
    filled_qty: "300",
    avg_price: "5599.5",
    fees: "0",
    created_ts: TS,
    updated_ts: TS,
  },
  bot_fills: {
    user_id: "'a'",
    run_id: "'run'",
    id: "'fill'",
    order_id: "'x'",
    client_id: "'order'",
    ticker: "'T'",
    book: "'ask'",
    price: "0",
    qty: "300",
    maker: "true",
    fee: "0",
    ts: TS,
  },
  bot_equity: { user_id: "'a'", run_id: "'run'", ts: TS, pnl: "-5" },
  trials: {
    user_id: "'a'",
    id: "'trial'",
    ts: TS,
    dataset_id: "'d'",
    dataset_version: "'1'",
    rule_hash: "'h'",
    rule: "'{}'",
    reaction: "'{}'",
    locked: "false",
    stats: "'{}'",
    verdict: "'loses'",
  },
  api_credentials: {
    user_id: "'a'",
    vault_entry: "'env'",
    exchange: "'kalshi_demo'",
    permission: "'read'",
    created_ts: TS,
  },
  predictions: {
    ts: TS,
    close_ts: TS,
    model: "0.5",
    blended: "0.5",
    contracts: "2.5",
    price: "10000",
    max_price: "10000",
    bid: "null",
    ask: "5700",
    feature_version: "1",
    minute: "1",
    verdict: "'trade'",
    side: "'yes'",
    ticker: "'T'",
    event_ticker: "'E'",
    series_ticker: "'S'",
    kind: "'updown'",
    index_source: "'estimate'",
    model_version: "'1'",
    features: "'{}'",
  },
  outcomes: {
    ticker: "'T'",
    event_ticker: "'E'",
    series_ticker: "'S'",
    kind: "'above'",
    open_ts: TS,
    close_ts: TS,
    result: "'no'",
    volume: "0",
    settled_ts: TS,
    recorded_ts: TS,
  },
  tier_results: {
    ticker: "'T'",
    tier: "'mega'",
    close_ts: TS,
    orders: "1",
    yes: "1",
    no: "1",
    profit: "-1",
    recorded_ts: TS,
  },
  whale_orders: {
    id: "'w'",
    ticker: "'T'",
    ts: TS,
    taker: "'no'",
    qty: "100",
    avg_price: "5633.25",
    worst_price: "5600",
    cost: "1",
    effective: "1",
    tier: "'whale'",
    prints: "1",
    levels: "1",
    sweep: "false",
    tail: "false",
    direction: "-1",
    ms_to_close: "1",
  },
  news_items: {
    id: "'n'",
    ts: TS,
    seen_ts: TS,
    source: "''",
    title: "''",
    url: "''",
    impact: "3",
    topics: "'{rates,market}'",
  },
} satisfies Record<string, Row>
type Table = keyof typeof ROWS
const TABLES = Object.keys(ROWS) as Table[]

/** A whole pick. A rule about one part of it is only met alone when the rest is right. */
const PICK: Row = {
  pick_finish: "'yes'",
  pick_side: "'no'",
  pick_buy_up_to: "0",
  pick_sell_from: "10000",
  pick_confidence: "'unproven'",
}

/** One change for every rule that breaks it and nothing else. */
const REFUSED: Record<string, [table: Table, change: Row]> = {
  users_role: ["users", { role: "'admin'" }],
  bot_runs_mode: ["bot_runs", { mode: "'Live'" }],
  bot_runs_stop_reason: ["bot_runs", { stop_reason: "'tired'" }],
  bot_orders_book: ["bot_orders", { book: "'yes'" }],
  bot_orders_tif: ["bot_orders", { tif: "'day'" }],
  bot_orders_status: ["bot_orders", { status: "''" }],
  bot_orders_price: ["bot_orders", { price: "10001" }],
  bot_orders_avg_price: ["bot_orders", { avg_price: "-0.5" }],
  bot_orders_filled_qty: ["bot_orders", { filled_qty: "301" }],
  bot_fills_book: ["bot_fills", { book: "'no'" }],
  bot_fills_price: ["bot_fills", { price: "-1" }],
  bot_fills_qty: ["bot_fills", { qty: "-1" }],
  trials_verdict: ["trials", { verdict: "'wins'" }],
  api_credentials_exchange: ["api_credentials", { exchange: "'other'" }],
  api_credentials_permission: ["api_credentials", { permission: "'all'" }],
  predictions_verdict: ["predictions", { verdict: "'maybe'" }],
  predictions_side: ["predictions", { side: "'both'" }],
  predictions_kind: ["predictions", { kind: "'daily'" }],
  predictions_index_source: ["predictions", { index_source: "'guess'" }],
  predictions_price: ["predictions", { price: "12000" }],
  predictions_max_price: ["predictions", { max_price: "10001" }],
  predictions_bid: ["predictions", { bid: "-1" }],
  predictions_ask: ["predictions", { ask: "10001" }],
  predictions_contracts: ["predictions", { contracts: "-0.01" }],
  predictions_pick_finish: ["predictions", { ...PICK, pick_finish: "'up'" }],
  predictions_pick_side: ["predictions", { ...PICK, pick_side: "'both'" }],
  predictions_pick_confidence: [
    "predictions",
    { ...PICK, pick_confidence: "'sure'" },
  ],
  predictions_pick_buy_up_to: [
    "predictions",
    { ...PICK, pick_buy_up_to: "10001" },
  ],
  predictions_pick_sell_from: [
    "predictions",
    { ...PICK, pick_sell_from: "-1" },
  ],
  predictions_pick_whole: ["predictions", { ...PICK, pick_side: "null" }],
  outcomes_kind: ["outcomes", { kind: "''" }],
  outcomes_result: ["outcomes", { result: "'void'" }],
  outcomes_volume: ["outcomes", { volume: "-1" }],
  tier_results_tier: ["tier_results", { tier: "'small'" }],
  whale_orders_taker: ["whale_orders", { taker: "'bid'" }],
  whale_orders_tier: ["whale_orders", { tier: "'huge'" }],
  whale_orders_direction: ["whale_orders", { direction: "2" }],
  whale_orders_avg_price: ["whale_orders", { avg_price: "10000.5" }],
  whale_orders_worst_price: ["whale_orders", { worst_price: "10001" }],
  whale_orders_qty: ["whale_orders", { qty: "-1" }],
  news_items_impact: ["news_items", { impact: "0" }],
  news_items_topics: ["news_items", { topics: "'{rates,sports}'" }],
}

let test: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
})
afterAll(() => test.close())
// Opening another one would take much longer.
beforeEach(() =>
  test.postgres.exec("drop schema if exists ktrader, drizzle cascade")
)

const put = (table: Table, change: Row = {}) => {
  const row: Row = { ...ROWS[table], ...change }
  return test.postgres.exec(
    `insert into ktrader.${table} (${Object.keys(row).join(", ")}) values (${Object.values(row).join(", ")})`
  )
}
const all = async () => {
  const found: unknown[] = []
  for (const table of TABLES)
    found.push(
      (await test.postgres.query(`select * from ktrader.${table}`)).rows
    )
  return found
}
const rules = async (where: string) =>
  (
    await test.postgres.query<{ name: string }>(
      `select conname as name from pg_constraint where connamespace = 'ktrader'::regnamespace and ${where} order by 1`
    )
  ).rows.map(({ name }) => name)

describe("a database that is in use", () => {
  it("keeps every row, and takes the same rows afterwards", async () => {
    await ensureSchema(test.db, MIGRATIONS.slice(0, 1))
    for (const table of TABLES) await put(table)
    const before = await all()
    await ensureSchema(test.db)
    // Every column has what it had. The new ones are empty.
    expect(await all()).toMatchObject(before)
    expect(await rules("not convalidated")).toEqual([])

    for (const table of [...TABLES].reverse())
      await test.postgres.exec(`delete from ktrader.${table}`)
    for (const table of TABLES) await put(table)
  })

  it("is guarded at once, and says which old row stands in the way", async () => {
    await ensureSchema(test.db, MIGRATIONS.slice(0, 1))
    await put("predictions", { side: "'both'" })
    await expect(ensureSchema(test.db)).rejects.toThrow('"predictions_side"')
    expect(await appliedMigrations(test.db)).toHaveLength(2)
    await expect(
      put("predictions", { side: "'both'", minute: "2" })
    ).rejects.toThrow('"predictions_side"')

    await test.postgres.exec("update ktrader.predictions set side = 'no'")
    await ensureSchema(test.db)
    expect(await rules("not convalidated")).toEqual([])
  })
})

describe("the tables", () => {
  it("refuse a word, a price or a quantity that cannot be", async () => {
    await ensureSchema(test.db)
    expect(await rules("contype = 'c'")).toEqual(Object.keys(REFUSED).sort())
    await put("users")
    await put("bot_runs")
    for (const [name, [table, change]] of Object.entries(REFUSED))
      await expect(put(table, change), name).rejects.toThrow(`"${name}"`)
  })

  it("take a prediction with a pick, with one that names no price, and without one", async () => {
    await ensureSchema(test.db)
    await put("predictions", PICK)
    const noPrice = { pick_buy_up_to: "null", pick_sell_from: "null" }
    await put("predictions", { ...PICK, ...noPrice, minute: "2" })
    await put("predictions", { minute: "3" })
    // A price of nothing is no pick either.
    await expect(
      put("predictions", { minute: "4", pick_buy_up_to: "5000" })
    ).rejects.toThrow('"predictions_pick_whole"')
  })

  it("do not lose what was traded with the person or the run", async () => {
    await ensureSchema(test.db)
    for (const table of TABLES) await put(table)
    const code = (statement: string) =>
      test.postgres.exec(statement).then(
        () => null,
        (error: unknown) => sqlState(error)
      )
    // A foreign key refuses. Which of the two codes it is depends on the version of Postgres.
    const refused = /^23(001|503)$/
    expect(await code("delete from ktrader.users")).toMatch(refused)
    for (const table of ["bot_orders", "bot_fills", "bot_equity"]) {
      expect(await code("delete from ktrader.bot_runs")).toMatch(refused)
      await test.postgres.exec(`delete from ktrader.${table}`)
    }
    expect(await code("delete from ktrader.bot_runs")).toBe(null)
  })
})

describe("the deploy step", () => {
  it("only says what it would do when asked to look, then does it once", async () => {
    const lines: string[] = []
    const step = (onlyLook: boolean) =>
      deploy(test.db, { onlyLook, say: (line) => lines.push(line) })
    const names = MIGRATIONS.map(({ tag }) => tag).join(", ")

    await step(true)
    expect(await appliedMigrations(test.db)).toEqual([])
    await step(false)
    await step(false)
    expect(await appliedMigrations(test.db)).toHaveLength(MIGRATIONS.length)
    expect(lines).toEqual([
      `Still to apply: ${names}`,
      `Applying: ${names}`,
      "Done.",
      "The database is up to date.",
    ])
  })
})
