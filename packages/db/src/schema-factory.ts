/**
 * The ledger of the factory (`@ktrader/core/factory/ledger`) and the links between its rows. It is research of ktrader
 * itself and belongs to no account, so it has no policy: the role for customers has no right on it at all, and the
 * login of the app reads it and adds to it. `factory-ledger.ts` is the only way in.
 *
 * Both are only ever added to. The triggers of the migration hold for every login: a row follows on the one before it,
 * and nothing is changed or taken out.
 */
import { LEDGER_STATES, LINK_WORDS } from "@ktrader/core/factory/ledger"
import type { Draft, LedgerKind, Link } from "@ktrader/core/factory/ledger"
import { sql } from "drizzle-orm"
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core"

import { ktrader, micros, moment, words } from "./schema-base"

const KINDS = Object.fromEntries(
  Object.keys(LEDGER_STATES).map((kind) => [kind, true])
) as Record<LedgerKind, true>
const LINKS = Object.fromEntries(
  LINK_WORDS.map((how) => [how, true])
) as Record<Link["how"], true>

export const factoryLedger = ktrader.table(
  "factory_ledger",
  {
    /** Counts from 1, without a gap. */
    place: integer("place").primaryKey(),
    id: text("id").notNull(),
    rev: integer("rev").notNull(),
    ts: moment("ts").notNull(),
    kind: text("kind").$type<LedgerKind>().notNull(),
    state: text("state").notNull(),
    body: jsonb("body").$type<Draft["body"]>().notNull(),
    by: text("by").notNull(),
    /** In millionths of a dollar. Null when nobody said what it cost. */
    cost: micros("cost"),
    /** Tokens of a model. Null in the same way. */
    usage: bigint("usage", { mode: "number" }),
    prevHash: text("prev_hash").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [
    uniqueIndex("factory_ledger_rev").on(t.id, t.rev),
    index("factory_ledger_ts").on(t.ts),
    words<LedgerKind>("factory_ledger_kind", t.kind, KINDS),
    check("factory_ledger_spent", sql`${t.cost} >= 0 and ${t.usage} >= 0`),
  ]
)

export const factoryLinks = ktrader.table(
  "factory_link",
  {
    fromId: text("from_id").notNull(),
    /** The id of a row, or an address of something outside (`ADDRESS`). */
    toId: text("to_id").notNull(),
    how: text("how").$type<Link["how"]>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.fromId, t.toId, t.how] }),
    // What rests on this?
    index("factory_link_to").on(t.toId),
    words<Link["how"]>("factory_link_how", t.how, LINKS),
  ]
)
