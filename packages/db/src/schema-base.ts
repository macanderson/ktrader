/**
 * What every table is made of: the schema, the kinds of column, the two roles
 * that customers' rows are read with, and the accounts those rows belong to.
 */
import { type SQL, sql, type SQLWrapper } from "drizzle-orm"
import {
  type AnyPgColumn,
  bigint,
  check,
  customType,
  pgPolicy,
  pgRole,
  pgSchema,
  text,
} from "drizzle-orm/pg-core"

import type { AccountState } from "./platform-words"

/** A schema of our own, so a database that already holds another app's `users` table is fine. */
export const ktrader = pgSchema("ktrader")

/** A moment: epoch milliseconds in TypeScript, `timestamptz` in Postgres. */
export const moment = customType<{ data: number; driverData: string }>({
  dataType: () => "timestamp with time zone",
  toDriver: (ms) => new Date(ms).toISOString(),
  fromDriver: (value) => new Date(value).getTime(),
})

/** Cash in millionths of a dollar. Exact in JavaScript up to nine billion dollars. */
export const micros = (name: string) => bigint(name, { mode: "number" })
/** Hundredths of a contract. */
export const qty = (name: string) => bigint(name, { mode: "number" })

/** The words of a list as SQL, with commas between them. */
export const listed = (allowed: Record<string, true>) =>
  sql.raw(
    Object.keys(allowed)
      .map((word) => `'${word}'`)
      .join(", ")
  )

/**
 * Lets the database refuse a word that is not in the list: a rule about "final"
 * must not miss a "Final". Name the type, and the compiler keeps the list complete.
 */
export const words = <T extends string>(
  name: string,
  column: SQLWrapper,
  allowed: Record<T, true>
) => check(name, sql`${column} in (${listed(allowed)})`)

/* Who may see a row */

/**
 * The role for one customer's work. It sees the rows of the account that the
 * transaction names and no others. `tenancy.ts` is the only way in.
 */
export const app = pgRole("ktrader_app").existing()

/** The role for the people and jobs that run ktrader. It sees every account, and every use of it is in the audit log. */
export const operator = pgRole("ktrader_operator").existing()

/** The account that the transaction works for. Null outside `withAccount`, and null equals nothing. */
export const currentAccount = sql`(select nullif(current_setting('app.account_id', true), ''))`

const seenByOperators = () =>
  pgPolicy("operator", {
    to: operator,
    using: sql`true`,
    withCheck: sql`true`,
  })

/** For a table that belongs to customers: an account reads and writes its own rows, an operator all of them. */
export const ownedBy = (account: AnyPgColumn) => [
  pgPolicy("account", {
    to: app,
    using: sql`${account} = ${currentAccount}`,
    withCheck: sql`${account} = ${currentAccount}`,
  }),
  seenByOperators(),
]

/** For a table that is nothing to customers. */
export const operatorsOnly = () => [seenByOperators()]

/** For a table that customers may read a part of. Every part of it is written by operators and jobs. */
export const shownWhen = (condition: SQL) => [
  pgPolicy("account", { for: "select", to: app, using: condition }),
  seenByOperators(),
]

/* Who a row belongs to */

/** The one account there was before there were accounts. The rows from that time belong to it. */
export const OWNER_ACCOUNT = "owner"

/** A tenant: a customer, or the owner. Everything that a tenant has points here. */
export const accounts = ktrader.table(
  "accounts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    state: text("state").$type<AccountState>().notNull(),
    createdTs: moment("created_ts").notNull(),
  },
  (t) => [
    // The setting that names the account is empty when there is none.
    check("accounts_id", sql`${t.id} <> ''`),
    words<AccountState>("accounts_state", t.state, {
      active: true,
      suspended: true,
      closed: true,
    }),
    ...ownedBy(t.id),
  ]
)

/**
 * Somebody who signs in. Holds no name or address: `user_profiles` does. `owner` is the
 * super user, and there is one. What somebody is in their own tenant is in `members`.
 */
export const users = ktrader.table(
  "users",
  {
    id: text("id").primaryKey(),
    role: text("role").$type<"owner" | "member">().notNull(),
    createdTs: moment("created_ts")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    words<"owner" | "member">("users_role", t.role, {
      owner: true,
      member: true,
    }),
    // `tenantOf` counts on it: nobody else can be made the super user, by mistake or otherwise.
    check(
      "users_one_super_user",
      sql`${t.role} <> 'owner' or ${t.id} = 'owner'`
    ),
    ...shownWhen(
      sql`exists (select 1 from ktrader.members m where m.user_id = ${t.id} and m.account_id = ${currentAccount})`
    ),
  ]
)

/** Which account a row belongs to. Accounts are closed, never deleted, so nothing cascades from here. */
export const accountId = () =>
  text("account_id")
    .notNull()
    .references(() => accounts.id)

/**
 * The same for a table from before there were accounts. What does not say whose
 * it is belongs to the owner: the version of the app that writes without an
 * account knows no other customer.
 */
export const accountIdOrOwner = () => accountId().default(OWNER_ACCOUNT)
