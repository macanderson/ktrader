/** What the migrations do to a database that is in use, and what it refuses from then on. */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { deploy, main } from "../scripts/migrate"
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

/** One row for each table that came with accounts and has a rule. */
const PLATFORM_ROWS = {
  accounts: { id: "'b'", name: "'B'", state: "'active'", created_ts: TS },
  members: { account_id: "'owner'", user_id: "'a'", role: "'member'" },
  access_grants: {
    account_id: "'owner'",
    id: "'grant'",
    feature: "'signals'",
    contract_type_id: "'t'",
    strategy_id: "null",
    from_ts: TS,
    source: "'operator'",
  },
  bots: {
    account_id: "'owner'",
    id: "'bot'",
    contract_type_id: "'t'",
    connection_id: "null",
    mode: "'paper'",
    limits: "'{}'",
    state: "'active'",
  },
  launch_gates: {
    gate: "'signals'",
    open: "true",
    evidence: "'letter'",
    changed_by: "'x'",
    changed_ts: TS,
  },
  products: { id: "'product'", name: "'P'", state: "'draft'" },
  product_grants: {
    product_id: "'product'",
    feature: "'strategy'",
    contract_type_id: "'t'",
    strategy_id: "'s'",
  },
  prices: {
    id: "'price'",
    product_id: "'product'",
    kind: "'flat_and_profit_share'",
    interval: "'month'",
    amount_cents: "0",
    share_bps: "10000",
  },
  profit_groups: {
    account_id: "'owner'",
    contract_type_id: "'t'",
    high_water: "0",
    total: "-5",
  },
  profit_statements: {
    account_id: "'owner'",
    id: "'statement'",
    contract_type_id: "'t'",
    month: "'2026-12'",
    net_profit: "-5",
    billable: "0",
    fee_cents: "0",
    state: "'draft'",
  },
  statement_parts: {
    account_id: "'owner'",
    statement_id: "'statement'",
    price_id: "'price'",
    net_profit: "-5",
    share_bps: "10000",
  },
  source_rights: { source: "'s'", use: "'internal'", evidence: "'letter'" },
  subscriptions: {
    account_id: "'owner'",
    id: "'subscription'",
    state: "'active'",
    created_ts: TS,
    updated_ts: TS,
  },
  trading_connections: {
    account_id: "'owner'",
    id: "'connection'",
    exchange: "'kalshi_demo'",
    encrypted_key: "'x'",
    key_name: "'k'",
    scopes: "'{read}'",
    state: "'active'",
  },
  market_payouts: {
    ticker: "'T'",
    event_ticker: "'E'",
    series_ticker: "'S'",
    close_ts: TS,
    payout: "4000",
    settled_ts: TS,
  },
  experiments: {
    user_id: "'a'",
    id: "'sample-exit-65'",
    title: "'T'",
    question: "'Q'",
    hypothesis: "'H'",
    subject: "'sample-rule'",
    variation: "'{}'",
    data: "'{}'",
    fingerprint: "'f'",
    status: "'planned'",
    verdict: "null",
    result: "null",
    links: "'{}'",
    created_ts: TS,
    updated_ts: TS,
  },
  experiment_readings: {
    user_id: "'a'",
    experiment_id: "'sample-exit-65'",
    n: "1",
    kind: "'judge'",
    ts: TS,
    data_from: "'2026-11-01'",
    data_to: "'2026-11-01'",
    metric: "'M'",
    unit: "'U'",
    luck_share: "1",
    provenance: "'lab'",
    by: "'tester'",
  },
  experiment_steps: {
    user_id: "'a'",
    experiment_id: "'sample-exit-65'",
    n: "1",
    text: "'S'",
  },
  strategies: {
    id: "'above-98'",
    name: "'N'",
    thesis: "'T'",
    contract_type_id: "'test-15m'",
    created_ts: TS,
  },
  strategy_versions: {
    id: "'above-98@1'",
    strategy_id: "'above-98'",
    n: "1",
    schema_version: "1",
    content_hash: `'${"0".repeat(64)}'`,
    contract_type_id: "'test-15m'",
    min_engine_version: "1",
    body: `'{"schemaVersion": 1, "contractTypeId": "test-15m"}'`,
    name: "'N'",
    note: "''",
    by: "'tester'",
  },
  experiment_strategies: {
    user_id: "'a'",
    experiment_id: "'sample-exit-65'",
    version_id: "'above-98@1'",
    role: "'tests'",
  },
} satisfies Record<string, Row>
type PlatformTable = keyof typeof PLATFORM_ROWS
const PLATFORM_TABLES = Object.keys(PLATFORM_ROWS) as PlatformTable[]

/** A whole pick. A rule about one part of it is only met alone when the rest is right. */
const PICK: Row = {
  pick_finish: "'yes'",
  pick_side: "'no'",
  pick_buy_up_to: "0",
  pick_sell_from: "10000",
  pick_confidence: "'unproven'",
}

/** One change for every rule that breaks it and nothing else. */
const REFUSED: Record<string, [table: Table | PlatformTable, change: Row]> = {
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
  market_payouts_payout: ["market_payouts", { payout: "10000" }],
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
  accounts_id: ["accounts", { id: "''" }],
  accounts_state: ["accounts", { state: "'gone'" }],
  members_role: ["members", { role: "'admin'" }],
  access_grants_feature: ["access_grants", { feature: "'all'" }],
  access_grants_source: ["access_grants", { source: "'friend'" }],
  access_grants_strategy: ["access_grants", { strategy_id: "'s'" }],
  bots_mode: ["bots", { mode: "'Live'", connection_id: "'c'" }],
  bots_state: ["bots", { state: "'gone'" }],
  bots_connection: ["bots", { mode: "'live'" }],
  launch_gates_gate: ["launch_gates", { gate: "'all'" }],
  launch_gates_evidence: ["launch_gates", { evidence: "''" }],
  products_state: ["products", { state: "'free'" }],
  product_grants_feature: [
    "product_grants",
    { feature: "'all'", strategy_id: "null" },
  ],
  product_grants_strategy: ["product_grants", { strategy_id: "null" }],
  prices_kind: ["prices", { kind: "'free'" }],
  prices_interval: ["prices", { interval: "'day'" }],
  prices_amount: ["prices", { amount_cents: "null" }],
  prices_share: ["prices", { share_bps: "10001" }],
  profit_groups_high_water: ["profit_groups", { total: "1" }],
  profit_statements_state: ["profit_statements", { state: "'done'" }],
  profit_statements_month_word: ["profit_statements", { month: "'2026-13'" }],
  profit_statements_amounts: ["profit_statements", { billable: "-1" }],
  statement_parts_share: ["statement_parts", { share_bps: "10001" }],
  source_rights_use: ["source_rights", { use: "'any'" }],
  source_rights_evidence: ["source_rights", { evidence: "''" }],
  subscriptions_state: ["subscriptions", { state: "'free'" }],
  trading_connections_exchange: [
    "trading_connections",
    { exchange: "'other'" },
  ],
  trading_connections_state: ["trading_connections", { state: "'gone'" }],
  trading_connections_key: ["trading_connections", { encrypted_key: "null" }],
  experiments_id: ["experiments", { id: "'Sample exit'" }],
  experiments_subject: ["experiments", { subject: "'sample-'" }],
  experiments_status: ["experiments", { status: "'finished'" }],
  experiments_verdict: ["experiments", { verdict: "'wins'" }],
  // Done, and the row has neither a verdict nor a result.
  experiments_done: ["experiments", { status: "'done'" }],
  experiments_follows_another: [
    "experiments",
    { follows_id: "'sample-exit-65'" },
  ],
  experiments_decides: [
    "experiments",
    {
      decides: `'{"metric": "m", "unit": "u", "bar": 1, "direction": "up"}'`,
    },
  ],
  experiment_readings_n: ["experiment_readings", { n: "0" }],
  experiment_readings_kind: ["experiment_readings", { kind: "'guess'" }],
  experiment_readings_provenance: [
    "experiment_readings",
    { provenance: "'heard'" },
  ],
  experiment_readings_days: [
    "experiment_readings",
    { data_to: "'2026-10-31'" },
  ],
  experiment_readings_luck_share: [
    "experiment_readings",
    { luck_share: "1.1" },
  ],
  experiment_steps_n: ["experiment_steps", { n: "0" }],
  strategies_id: ["strategies", { id: "'Above 98'" }],
  strategies_retired: ["strategies", { retired_ts: TS }],
  strategy_versions_n: ["strategy_versions", { id: "'above-98@0'", n: "0" }],
  strategy_versions_id: ["strategy_versions", { id: "'above-98@2'" }],
  strategy_versions_content_hash: [
    "strategy_versions",
    { content_hash: "'F'" },
  ],
  strategy_versions_body: [
    "strategy_versions",
    {
      body: `'{"schemaVersion": 1, "contractTypeId": "test-15m", "size": {}}'`,
    },
  ],
  strategy_versions_withdrawn: ["strategy_versions", { withdrawn_ts: TS }],
  experiment_strategies_role: ["experiment_strategies", { role: "'likes'" }],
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

const put = (table: Table | PlatformTable, change: Row = {}) => {
  const row: Row = { ...{ ...ROWS, ...PLATFORM_ROWS }[table], ...change }
  return test.postgres.exec(
    `insert into ktrader.${table} (${Object.keys(row).join(", ")}) values (${Object.values(row).join(", ")})`
  )
}
const all = async () => {
  const found: unknown[] = []
  for (const table of TABLES)
    found.push(
      (
        await test.postgres.query(
          // The migrations for accounts add one person, the owner.
          `select * from ktrader.${table}${table === "users" ? " where id <> 'owner'" : ""}`
        )
      ).rows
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

    // The triggers rest, because no part of a run can be taken out by itself.
    await test.postgres.exec("set session_replication_role = replica")
    for (const table of [...TABLES].reverse())
      await test.postgres.exec(`delete from ktrader.${table}`)
    await test.postgres.exec("set session_replication_role = origin")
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
    // Without the change that breaks a rule, every row is a good one.
    for (const table of PLATFORM_TABLES) await put(table)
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

  it("take the reason of a coin without numbers, also where rows were written before the word existed", async () => {
    const at = MIGRATIONS.findIndex(
      ({ tag }) => tag === "0009_predictions_no_model"
    )
    await ensureSchema(test.db, MIGRATIONS.slice(0, at))
    await put("predictions", { verdict: "'stale_data'" })
    const unfitted = { verdict: "'no_model'", minute: "2" }
    await expect(put("predictions", unfitted)).rejects.toThrow(
      '"predictions_verdict"'
    )

    await ensureSchema(test.db)
    await put("predictions", unfitted)
    await expect(
      put("predictions", { verdict: "'maybe'", minute: "3" })
    ).rejects.toThrow('"predictions_verdict"')
    // The row from before was read too: no rule is left unchecked.
    expect(await rules("not convalidated")).toEqual([])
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
    // No part of a run goes by itself, and neither does the run.
    const parts = ["bot_equity", "bot_fills", "bot_orders", "bot_runs"]
    for (const table of parts)
      expect(await code(`delete from ktrader.${table}`), table).toBe("23001")
    // Only a delete of the whole run, which is written down.
    await test.postgres.exec(
      `insert into ktrader.deleted_runs values ('a', 'owner', 'run', ${TS}, null, ${TS})`
    )
    for (const table of parts) {
      const { rows } = await test.postgres.query(`select from ktrader.${table}`)
      expect(rows, table).toEqual([])
    }
  })
})

describe("the deploy step", () => {
  it("only says what it would do when asked to look, then does it once", async () => {
    const lines: string[] = []
    const step = (onlyLook: boolean) =>
      deploy(test.db, {
        onlyLook,
        newDatabase: true,
        say: (line) => lines.push(line),
      })
    const names = MIGRATIONS.map(({ tag }) => tag).join(", ")

    expect(await step(true)).toBe(MIGRATIONS.length)
    expect(await appliedMigrations(test.db)).toEqual([])
    expect(await step(false)).toBe(0)
    expect(await step(false)).toBe(0)
    expect(await appliedMigrations(test.db)).toHaveLength(MIGRATIONS.length)
    const database = "Database: postgres"
    expect(lines).toEqual([
      database,
      `Still to apply: ${names}`,
      database,
      `Applying: ${names}`,
      "Done.",
      database,
      "The database is up to date.",
    ])
  })

  it.each([
    ["to apply", false],
    ["with --check", true],
  ])(
    "leaves a database that is not ktrader's untouched: %s",
    async (_, onlyLook) => {
      // Another app's database, with a log of migrations of its own.
      await test.postgres.exec(`
        drop table if exists public.invoices;
        create table public.invoices (id int);
        create schema drizzle;
        create table drizzle."__drizzle_migrations" (id serial, hash text, created_at bigint);`)
      const relations = async () =>
        (
          await test.postgres.query(
            `select schemaname, tablename from pg_tables
             where schemaname not in ('pg_catalog', 'information_schema') order by 1, 2`
          )
        ).rows
      const before = await relations()
      const lines: string[] = []

      await expect(
        deploy(test.db, { onlyLook, say: (line) => lines.push(line) })
      ).rejects.toThrow(
        /"postgres" has none of ktrader's migrations.*--new-database/
      )
      expect(lines).toEqual(["Database: postgres"])
      expect(await relations()).toEqual(before)
    }
  )

  it("goes on without the word in a database of ktrader that is behind", async () => {
    await ensureSchema(test.db, MIGRATIONS.slice(0, 1))
    const lines: string[] = []
    const say = (line: string) => lines.push(line)

    expect(await deploy(test.db, { onlyLook: true, say })).toBe(
      MIGRATIONS.length - 1
    )
    expect(await deploy(test.db, { onlyLook: false, say })).toBe(0)
    expect(await appliedMigrations(test.db)).toHaveLength(MIGRATIONS.length)
  })

  it.each([
    [[], { onlyLook: false, newDatabase: false }],
    [["--check"], { onlyLook: true, newDatabase: false }],
    [["--new-database"], { onlyLook: false, newDatabase: true }],
  ])("reads the words of the command: %j", async (args, options) => {
    const run = vi.fn().mockResolvedValue(0)
    await main(args, { DATABASE_OWNER_URL: "postgres://made-up" }, run)
    expect(run).toHaveBeenCalledExactlyOnceWith("postgres://made-up", options)
  })
})
