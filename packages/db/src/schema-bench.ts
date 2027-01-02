/**
 * The log of moves of the bench: one row for each time that a leg was seen in another state
 * than before. `@ktrader/core/bench/moves` says what a row holds and when there is one, and
 * `bench-moves.ts` is the only way in.
 *
 * It is only ever added to. The triggers of migration 0025 hold for every login.
 */
import type { BenchMove } from "@ktrader/core/bench/moves"
import type { BenchState } from "@ktrader/core/bench/states"
import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
} from "drizzle-orm/pg-core"

import { accountId, ktrader, moment, ownedBy, words } from "./schema-base"

const STATES: Record<BenchState, true> = {
  live: true,
  resting: true,
  ready: true,
  candidate: true,
  paper: true,
  retired: true,
  idle: true,
}

export const benchMoves = ktrader.table(
  "bench_moves",
  {
    accountId: accountId(),
    hash: text("rule_hash").notNull(),
    series: text("series").notNull(),
    n: integer("n").notNull(),
    version: text("version"),
    name: text("name").notNull(),
    from: text("from_state").$type<BenchState>(),
    to: text("to_state").$type<BenchState>().notNull(),
    at: moment("at").notNull(),
    by: text("by").notNull(),
    condition: text("condition").$type<BenchMove["condition"]>().notNull(),
    numbers: jsonb("numbers").$type<BenchMove["numbers"]>().notNull(),
    why: text("why").notNull(),
    candidate: integer("candidate_place"),
    /** No foreign key: what was written stays as it was, whatever becomes of the experiment. */
    experiment: text("experiment_id"),
    bots: jsonb("bot_ids").$type<string[]>().notNull(),
  },
  (t) => [
    // Two jobs that see the same change work out the same `n`, and the second one adds nothing.
    primaryKey({
      name: "bench_moves_pk",
      columns: [t.accountId, t.hash, t.series, t.n],
    }),
    index("bench_moves_at").on(t.accountId, t.at),
    words<BenchState>("bench_moves_from", t.from, STATES),
    words<BenchState>("bench_moves_to", t.to, STATES),
    // The first row of a leg comes from nowhere, and no other one does.
    check(
      "bench_moves_first",
      sql`${t.n} >= 1 and (${t.n} = 1) = (${t.from} is null)`
    ),
    check("bench_moves_moves", sql`${t.from} <> ${t.to}`),
    ...ownedBy(t.accountId),
  ]
)
