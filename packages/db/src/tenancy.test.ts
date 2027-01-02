/** The wall between customers. Every table that has an account is found by its columns, so a new one is tested as well. */
import { eq, getTableColumns, is, sql } from "drizzle-orm"
import { getTableConfig, PgTable } from "drizzle-orm/pg-core"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { listAllAudit, listAudit, noteForOperator } from "./audit"
import { type Db, ensureSchema, sqlState } from "./client"
import * as schema from "./schema"
import { listSignals, recordSignalResults, recordSignals } from "./signals"
import {
  customer,
  fillAccount,
  fillCatalog,
  OPERATOR,
  reasonOf,
  signal,
} from "./testing/accounts"
import {
  deployAndSignIn,
  openTestDatabase,
  SETUP_NAMES,
  SETUPS,
  signInAsOwner,
  type TestDatabase,
} from "./testing/database"
import { NOW } from "./testing/samples"
import { withAccount, withOperator, within } from "./tenancy"

const one = customer(1)
const two = customer(2)

let test: TestDatabase
let db: Db
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
  await fillCatalog(db)
  await fillAccount(db, 1)
  await fillAccount(db, 2)
})
afterAll(() => test.close())

/** The tables of customers, from the code. `accounts` is the one whose own id is the account. */
const customerTables = Object.values(schema)
  .filter((table) => is(table, PgTable))
  .filter((table) => "accountId" in getTableColumns(table))
  .map((table) => getTableConfig(table).name)
  .concat("accounts")
  .sort()
const accountColumn = (table: string) =>
  table === "accounts" ? "id" : "account_id"

const accountsIn = async (
  where: Db,
  table: string
): Promise<(string | null)[]> => {
  const column = sql.identifier(accountColumn(table))
  const rows = await where
    .selectDistinct({ account: sql<string | null>`${column}` })
    .from(sql`ktrader.${sql.identifier(table)}`)
    .orderBy(sql`1`)
  return rows.map(({ account }) => account)
}

const failure = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => null,
    (error: unknown) => error
  )
const codeOf = async (work: Promise<unknown>) => sqlState(await failure(work))

describe("every table with an account", () => {
  it("is known to the code, and the other way round", async () => {
    const { rows } = await test.postgres.query<{ name: string }>(`
      select t.table_name as name
      from information_schema.columns c
      join information_schema.tables t using (table_schema, table_name)
      where table_schema = 'ktrader' and column_name = 'account_id' and table_type = 'BASE TABLE'
      order by 1`)
    expect([...rows.map(({ name }) => name), "accounts"].sort()).toEqual(
      customerTables
    )
    expect(customerTables.length).toBeGreaterThan(20)
  })

  it("has row-level security with a policy for each role", async () => {
    const { rows } = await test.postgres.query<{
      name: string
      secured: boolean
      forced: boolean
      roles: string[] | null
    }>(`
      select c.relname as name, c.relrowsecurity as secured, c.relforcerowsecurity as forced,
        (select array_agg(r::text order by r::text) from pg_policies p, unnest(p.roles) r
          where p.schemaname = 'ktrader' and p.tablename = c.relname and r::text in ('ktrader_app', 'ktrader_operator')) as roles
      from pg_class c
      where c.relnamespace = 'ktrader'::regnamespace and c.relkind = 'r'`)
    const found = new Map(rows.map((row) => [row.name, row]))
    for (const name of customerTables)
      expect(found.get(name)).toEqual({
        name,
        secured: true,
        forced: true,
        roles: ["ktrader_app", "ktrader_operator"],
      })
  })

  it("has a policy that compares the account", async () => {
    const { rows } = await test.postgres.query<{
      name: string
      using: string
      check: string | null
    }>(`
      select tablename as name, qual as using, with_check as check
      from pg_policies where schemaname = 'ktrader' and 'ktrader_app' = any(roles)`)
    for (const name of customerTables) {
      const policies = rows.filter((row) => row.name === name)
      expect(policies, name).toHaveLength(1)
      for (const rule of [policies[0]?.using, policies[0]?.check])
        expect(rule, name).toMatch(
          new RegExp(`${accountColumn(name)} = .*app\\.account_id`, "s")
        )
    }
  })

  it("is open without a role only where the version before accounts needs it", async () => {
    const { rows } = await test.postgres.query<{
      name: string
      using: string
    }>(`
      select tablename as name, qual as using from pg_policies
      where schemaname = 'ktrader' and not roles && array['ktrader_app', 'ktrader_operator']::name[]
      order by 1`)
    const before = [
      "alerts",
      "api_credentials",
      "bench_moves",
      "bot_equity",
      "bot_fills",
      "bot_orders",
      "bot_runs",
      "deleted_runs",
      "experiment_readings",
      "experiment_steps",
      "experiment_strategies",
      "experiments",
      "saved_rules",
      "settings",
      "strategies",
      "strategy_versions",
      "trials",
    ]
    expect(rows).toEqual(
      [
        ...before.map((name) => ({
          name,
          using: "(account_id = 'owner'::text)",
        })),
        { name: "signal_results", using: "true" },
        { name: "signals", using: "true" },
        { name: "users", using: "(id = 'owner'::text)" },
      ].sort((a, b) => (a.name < b.name ? -1 : 1))
    )
    // A policy for everybody would also be one for the role of customers.
    const everybody = await test.postgres.query(
      "select 1 from pg_policies where schemaname = 'ktrader' and 'public' = any(roles)"
    )
    expect(everybody.rows).toEqual([])
  })

  it("gives a query without a filter the rows of one account only", async () => {
    for (const table of customerTables) {
      // Without this the rest would prove nothing.
      expect(await accountsIn(db, table), table).toEqual(
        expect.arrayContaining(["account-1", "account-2"])
      )
      for (const viewer of [one, two])
        expect(
          await withAccount(viewer, (scope) => accountsIn(scope.db, table), db),
          table
        ).toEqual([viewer.accountId])
    }
  })

  it("keeps what a bot traded, and the run it belongs to, from everybody", async () => {
    const remove = (table: string) =>
      codeOf(
        withOperator(
          OPERATOR,
          "test",
          (scope) =>
            scope.db.execute(
              sql`delete from ktrader.${sql.identifier(table)} where account_id = 'account-1'`
            ),
          db
        )
      )
    for (const table of ["bot_orders", "bot_fills", "bot_equity"])
      expect(await remove(table), table).toBe("42501")
    // The operator may remove a run, but not one that has any of these.
    expect(["23001", "23503"]).toContain(await remove("bot_runs"))
  })

  it("gives an account that does not exist nothing", async () => {
    for (const table of customerTables)
      expect(
        await withAccount(
          customer(9),
          (scope) => accountsIn(scope.db, table),
          db
        ),
        table
      ).toEqual([])
  })

  it("lets nobody change, remove or take over a row of somebody else", async () => {
    for (const table of customerTables) {
      const name = sql.identifier(table)
      const account = sql.identifier(accountColumn(table))
      const count = async () =>
        (
          await test.postgres.query(
            `select 1 from ktrader.${table} where ${accountColumn(table)} = 'account-2'`
          )
        ).rows.length
      const before = await count()
      for (const attempt of [
        sql`update ktrader.${name} set ${account} = 'account-1' where ${account} = 'account-2'`,
        sql`delete from ktrader.${name} where ${account} = 'account-2'`,
        sql`update ktrader.${name} set ${account} = 'account-2'`,
      ]) {
        // The role may not do this at all, or it finds nothing, or the new row is refused.
        const code = await codeOf(
          withAccount(one, (scope) => scope.db.execute(attempt), db)
        )
        expect([null, "42501"], table).toContain(code)
        expect(await count(), table).toBe(before)
      }
    }
  })

  it("lets nobody write a row for somebody else", async () => {
    const theirs = { accountId: two.accountId, userId: two.userId }
    const attempts = (tx: Db) => [
      tx
        .insert(schema.settings)
        .values({ ...theirs, key: "x", value: 1, updatedTs: NOW }),
      tx.insert(schema.consents).values({
        ...theirs,
        document: "terms",
        version: "2",
        acceptedTs: NOW,
      }),
      tx.insert(schema.botControl).values({
        ...theirs,
        botId: "bot",
        version: 9,
        updatedTs: NOW,
        body: {},
      }),
      tx.insert(schema.auditLog).values({
        accountId: two.accountId,
        actor: "user:person-2",
        action: "x",
        detail: {},
      }),
    ]
    for (const i of attempts(db).keys())
      expect(
        await codeOf(
          withAccount(one, async (scope) => attempts(scope.db)[i], db)
        )
      ).toBe("42501")
  })
})

describe("the two roles", () => {
  it("cannot sign in, get around a policy or own a table", async () => {
    const { rows } = await test.postgres.query(`
      select rolname, rolcanlogin, rolsuper, rolbypassrls, rolcreaterole,
        exists (select from pg_class c where c.relowner = r.oid) as owns
      from pg_roles r where rolname in ('ktrader_app', 'ktrader_operator') order by 1`)
    const nothing = {
      rolcanlogin: false,
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      owns: false,
    }
    expect(rows).toEqual([
      { rolname: "ktrader_app", ...nothing },
      { rolname: "ktrader_operator", ...nothing },
    ])
  })

  it("last for one transaction, whether it succeeds or fails", async () => {
    const now = async () => {
      const { rows } = await test.postgres.query(
        "select current_user = session_user as self, coalesce(current_setting('app.account_id', true), '') as account"
      )
      return rows
    }
    const clean = [{ self: true, account: "" }]
    await withAccount(one, () => Promise.resolve(), db)
    expect(await now()).toEqual(clean)
    await failure(withAccount(one, () => Promise.reject(new Error("x")), db))
    expect(await now()).toEqual(clean)
    await withOperator(OPERATOR, "test", () => Promise.resolve(), db)
    expect(await now()).toEqual(clean)
  })

  it("leave customers without what is not for them", async () => {
    for (const statement of [
      "select encrypted_key from ktrader.trading_connections",
      "select * from ktrader.trading_connections",
      "select * from ktrader.billing_events",
      "select * from ktrader.source_rights",
      "select evidence from ktrader.launch_gates",
      "select * from ktrader.predictions",
      "insert into ktrader.access_grants select * from ktrader.access_grants",
      "update ktrader.access_grants set until_ts = null",
      "update ktrader.accounts set state = 'active'",
      "update ktrader.profit_groups set high_water = 0",
      "update ktrader.members set role = 'owner'",
      "insert into ktrader.users (id, role) values ('x', 'owner')",
    ])
      expect(
        await codeOf(
          withAccount(one, (scope) => scope.db.execute(sql.raw(statement)), db)
        ),
        statement
      ).toBe("42501")
  })

  it("let nobody in with no name, no account, no reason or half way", async () => {
    const nothing = () => Promise.resolve()
    await expect(
      withAccount({ ...one, accountId: "" }, nothing, db)
    ).rejects.toThrow("no account")
    await expect(
      withAccount({ ...one, userId: "" }, nothing, db)
    ).rejects.toThrow("no account")
    await expect(
      withOperator({ operatorId: "" }, "test", nothing, db)
    ).rejects.toThrow("no operator")
    await expect(withOperator(OPERATOR, " ", nothing, db)).rejects.toThrow(
      "say why"
    )
    await db.transaction(async (tx) => {
      await expect(withAccount(one, nothing, tx)).rejects.toThrow(
        "start of a transaction"
      )
    })
  })

  it("undo everything when the work fails", async () => {
    await failure(
      withAccount(
        one,
        async ({ db: tx }) => {
          await tx
            .update(schema.accounts)
            .set({ name: "Changed" })
            .where(eq(schema.accounts.id, one.accountId))
          throw new Error("no")
        },
        db
      )
    )
    const [account] = await db
      .select()
      .from(schema.accounts)
      .where(eq(schema.accounts.id, one.accountId))
    expect(account?.name).toBe("Customer 1")
  })
})

describe.each(SETUP_NAMES)("the app, signed in as %s", (setup) => {
  let signedIn: TestDatabase
  beforeAll(async () => {
    signedIn = await openTestDatabase()
    await signInAsOwner(signedIn)
    await deployAndSignIn(signedIn, setup)
    await fillCatalog(signedIn.db)
    await fillAccount(signedIn.db, 1)
    await fillAccount(signedIn.db, 2)
  })
  afterAll(() => signedIn.close())

  it("sees no row of a customer without taking a role", async () => {
    for (const table of customerTables) {
      const seen = await accountsIn(signedIn.db, table)
      expect(["owner"], table).toEqual(expect.arrayContaining(seen))
      expect(
        await withAccount(
          one,
          (scope) => accountsIn(scope.db, table),
          signedIn.db
        ),
        table
      ).toEqual([one.accountId])
    }
  })

  it("writes down signals without taking a role", async () => {
    await recordSignals(signedIn.db, [signal(), signal()])
    const result = { result: "yes", profit: 1, settledTs: NOW } as const
    await recordSignalResults(signedIn.db, [
      { ...result, signalId: "signal-1" },
    ])
    const { rows } = await withOperator(
      OPERATOR,
      "test",
      (scope) => listSignals(scope),
      signedIn.db
    )
    expect(rows).toEqual([{ ...signal(), result }])
  })

  it.runIf(SETUPS[setup].app === "ktrader_runtime")(
    "opens no gate, gives no right and sells nothing without taking a role",
    async () => {
      const { db: plain } = signedIn
      for (const attempt of [
        plain.insert(schema.launchGates).values({
          gate: "bots",
          open: true,
          evidence: "none",
          changedBy: "nobody",
          changedTs: NOW,
        }),
        plain
          .insert(schema.sourceRights)
          .values({ source: "a", use: "display", evidence: "none" }),
        plain
          .insert(schema.contractTypeState)
          .values({ contractTypeId: "a", onSale: true, changedTs: NOW }),
        plain.insert(schema.billingEvents).values({ id: "a", receivedTs: NOW }),
        plain
          .insert(schema.products)
          .values({ id: "a", name: "A", state: "on_sale" }),
      ])
        expect(await codeOf(attempt)).toBe("42501")
    }
  )

  it.runIf(SETUPS[setup].logins !== "never")(
    "lets a later deploy step reach every customer",
    async () => {
      await signedIn.postgres.exec("set session authorization ktrader_migrator")
      const found = await withOperator(
        OPERATOR,
        "test",
        (scope) => accountsIn(scope.db, "accounts"),
        signedIn.db
      )
      await signedIn.postgres.exec(
        `set session authorization ${SETUPS[setup].app}`
      )
      expect(found).toEqual(["account-1", "account-2", "owner"])
    }
  )

  it("knows no person but the owner", async () => {
    const people = await signedIn.db.select().from(schema.users)
    expect(people.map(({ id }) => id)).toEqual(["owner"])
  })

  it("cannot write a row for a customer either", async () => {
    const theirs = { accountId: two.accountId, userId: two.userId }
    expect(
      await codeOf(
        signedIn.db
          .insert(schema.settings)
          .values({ ...theirs, key: "x", value: 1, updatedTs: NOW })
      )
    ).toBe("42501")
    await signedIn.db.update(schema.bots).set({ state: "archived" })
    const { rows } = await signedIn.postgres.query<{ all: boolean }>(
      "select pg_has_role(current_user, 'ktrader_operator', 'usage') as all"
    )
    expect(rows).toEqual([{ all: false }])
    const states = await withOperator(
      OPERATOR,
      "test",
      (scope) =>
        scope.db.select({ state: schema.bots.state }).from(schema.bots),
      signedIn.db
    )
    expect(states).toEqual([{ state: "active" }, { state: "active" }])
  })
})

describe("an operator", () => {
  it("sees every account, and one account through `within`", async () => {
    await withOperator(
      OPERATOR,
      "test",
      async (scope) => {
        for (const table of customerTables)
          expect(await accountsIn(scope.db, table), table).toEqual(
            expect.arrayContaining(["account-1", "account-2"])
          )
        const { rows } = await listAudit(within(scope, two.accountId))
        expect(new Set(rows.map((row) => row.accountId))).toEqual(
          new Set([two.accountId])
        )
      },
      db
    )
  })

  it("leaves a line in the log each time, also when the work fails", async () => {
    const log = () =>
      withOperator(OPERATOR, "read", (scope) => listAllAudit(scope), db)
    await failure(
      withOperator(
        { operatorId: "clumsy" },
        "A test that fails",
        async (scope) => {
          await noteForOperator(scope, { action: "undone" })
          throw new Error("no")
        },
        db
      )
    )
    const { rows } = await log()
    expect(rows.filter((row) => row.actor === "operator:clumsy")).toEqual([
      expect.objectContaining({
        accountId: null,
        action: "operator.enter",
        detail: { reason: "A test that fails" },
      }),
    ])
  })

  it("stays out of what customers see of the log", async () => {
    const { rows } = await withAccount(one, (scope) => listAudit(scope), db)
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) expect(row.actor).toBe("user:person-1")
    // Nor can a customer write a line in an operator's name.
    expect(
      await codeOf(
        withAccount(
          one,
          (scope) =>
            scope.db.insert(schema.auditLog).values({
              accountId: one.accountId,
              actor: "operator:tester",
              action: "x",
              detail: {},
            }),
          db
        )
      )
    ).toBe("42501")
  })
})

describe("what is only added to", () => {
  it("refuses a change, a removal and being emptied, from everybody", async () => {
    await test.postgres.exec(`
      insert into ktrader.signals values ('kept', 't', 's', 1, 'c', 'T', 'E', now(), now(), 'yes', 0.5, 1, 1, 1, 1, 'm')`)
    for (const table of ["signals", "consents", "audit_log", "bot_signal_log"])
      for (const statement of [
        `update ktrader.${table} set ${table === "signals" ? "ticker = ''" : "account_id = account_id"}`,
        `delete from ktrader.${table}`,
        `truncate ktrader.${table} cascade`,
      ]) {
        const error = await failure(db.execute(sql.raw(statement)))
        expect(sqlState(error), statement).toBe("23001")
        expect(reasonOf(error)).toContain("only ever added to")
      }
  })
})
