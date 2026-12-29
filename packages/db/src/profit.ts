/**
 * The profit share: one running total for each account and contract type, and one
 * statement for each month of it. Core's `closeProfitMonth` does the sums, and
 * operators and jobs write them down here. Customers read their own.
 *
 * A statement goes from draft to review to final to charged. From final on
 * nothing about it changes, its trades and corrections included: Postgres
 * refuses. A mistake is put right in a later month.
 */
import { and, asc, desc, eq } from "drizzle-orm"

import { noteForOperator } from "./audit"
import type { StatementState } from "./platform-words"
import { chunks, omit, ROWS_AT_ONCE } from "./rows"
import {
  profitGroups,
  profitStatements,
  statementAdjustments,
  statementParts,
  statementTrades,
} from "./schema"
import type { OperatorScope, Within } from "./tenancy"

/** In millionths of a dollar, like every amount here. */
export interface GroupTotals {
  /** The highest that the total has been at the end of a month. */
  highWater: number
  total: number
}

export interface ProfitGroup extends GroupTotals {
  accountId: string
  contractTypeId: string
}

export interface ProfitStatement {
  accountId: string
  id: string
  contractTypeId: string
  /** As in `2027-01`. */
  month: string
  netProfit: number
  billable: number
  feeCents: number
  state: StatementState
  providerInvoiceId: string | null
}

export interface StatementPart {
  priceId: string
  netProfit: number
  /** In 1/100 of a percent. */
  shareBps: number
}

export interface StatementTrade {
  /** The same trade always has the same id, so it counts once. */
  id: string
  botId: string
  priceId: string
  ticker: string
  closedTs: number
  /** Before the exchange's fees. */
  profit: number
  fees: number
}

export interface StatementAdjustment {
  id: string
  priceId: string
  amount: number
  /** The customer reads this. */
  reason: string
}

export interface WholeStatement extends ProfitStatement {
  parts: StatementPart[]
  trades: StatementTrade[]
  adjustments: StatementAdjustment[]
}

export async function listProfitGroups({
  db,
  accountId,
}: Within): Promise<ProfitGroup[]> {
  return db
    .select()
    .from(profitGroups)
    .where(eq(profitGroups.accountId, accountId))
    .orderBy(asc(profitGroups.contractTypeId))
}

/** Newest month first. */
export async function listStatements({
  db,
  accountId,
}: Within): Promise<ProfitStatement[]> {
  return db
    .select()
    .from(profitStatements)
    .where(eq(profitStatements.accountId, accountId))
    .orderBy(desc(profitStatements.month), asc(profitStatements.contractTypeId))
}

/** A statement with everything it is made of. */
export async function readStatement(
  { db, accountId }: Within,
  id: string
): Promise<WholeStatement | null> {
  const [statement] = await db
    .select()
    .from(profitStatements)
    .where(isStatement(accountId, id))
  if (!statement) return null
  const parts = await db
    .select()
    .from(statementParts)
    .where(
      and(
        eq(statementParts.accountId, accountId),
        eq(statementParts.statementId, id)
      )
    )
    .orderBy(asc(statementParts.priceId))
  const trades = await db
    .select()
    .from(statementTrades)
    .where(
      and(
        eq(statementTrades.accountId, accountId),
        eq(statementTrades.statementId, id)
      )
    )
    .orderBy(asc(statementTrades.closedTs), asc(statementTrades.id))
  const adjustments = await db
    .select()
    .from(statementAdjustments)
    .where(
      and(
        eq(statementAdjustments.accountId, accountId),
        eq(statementAdjustments.statementId, id)
      )
    )
    .orderBy(asc(statementAdjustments.id))
  return {
    ...statement,
    parts: parts.map((row) => omit(row, "accountId", "statementId")),
    trades: trades.map((row) => omit(row, "accountId", "statementId")),
    adjustments: adjustments.map((row) =>
      omit(row, "accountId", "statementId")
    ),
  }
}

/** Starts the statement of a month, and the running total with the first one. Safe to repeat. */
export async function openStatement(
  { db }: OperatorScope,
  {
    accountId,
    id,
    contractTypeId,
    month,
  }: Pick<ProfitStatement, "accountId" | "id" | "contractTypeId" | "month">
): Promise<void> {
  await db
    .insert(profitGroups)
    .values({ accountId, contractTypeId, highWater: 0, total: 0 })
    .onConflictDoNothing()
  await db
    .insert(profitStatements)
    .values({
      accountId,
      id,
      contractTypeId,
      month,
      netProfit: 0,
      billable: 0,
      feeCents: 0,
      state: "draft",
    })
    // The same statement again is fine. A second one for the same month fails.
    .onConflictDoNothing({
      target: [profitStatements.accountId, profitStatements.id],
    })
}

/** Adds closed trades. Returns the ids of those that are new: a trade that is in a statement already stays where it is. */
export async function addStatementTrades(
  { db }: OperatorScope,
  accountId: string,
  statementId: string,
  trades: readonly StatementTrade[]
): Promise<string[]> {
  const added: string[] = []
  for (const rows of chunks(trades, ROWS_AT_ONCE)) {
    const saved = await db
      .insert(statementTrades)
      .values(rows.map((trade) => ({ ...trade, accountId, statementId })))
      .onConflictDoNothing()
      .returning({ id: statementTrades.id })
    added.push(...saved.map(({ id }) => id))
  }
  return added
}

/** Adds something to a statement or takes something off, with the reason. */
export async function addAdjustment(
  scope: OperatorScope,
  accountId: string,
  statementId: string,
  adjustment: StatementAdjustment
): Promise<void> {
  await scope.db
    .insert(statementAdjustments)
    .values({ ...adjustment, accountId, statementId })
  await noteForOperator(scope, {
    accountId,
    action: "statement.adjust",
    target: statementId,
    detail: { ...adjustment },
  })
}

/** Writes down the sums and makes it a draft again, because whoever reviewed it saw other ones. */
export async function saveStatementSums(
  { db }: OperatorScope,
  accountId: string,
  statementId: string,
  {
    parts,
    netProfit,
    billable,
    feeCents,
  }: Pick<WholeStatement, "parts" | "netProfit" | "billable" | "feeCents">
): Promise<void> {
  await db
    .update(profitStatements)
    .set({ netProfit, billable, feeCents, state: "draft" })
    .where(isStatement(accountId, statementId))
  await db
    .delete(statementParts)
    .where(
      and(
        eq(statementParts.accountId, accountId),
        eq(statementParts.statementId, statementId)
      )
    )
  if (parts.length > 0)
    await db
      .insert(statementParts)
      .values(parts.map((part) => ({ ...part, accountId, statementId })))
}

/** Puts a draft up for review. False when it is not a draft. */
export const reviewStatement = (
  scope: OperatorScope,
  accountId: string,
  id: string
): Promise<boolean> => move(scope, accountId, id, "draft", "in_review")

/**
 * Makes a statement final and moves the running total along. `from` is what the
 * sums were made with. False when the total has moved since then or the statement
 * is not in review: then nothing happens.
 */
export async function finalizeStatement(
  scope: OperatorScope,
  accountId: string,
  id: string,
  { from, to }: { from: GroupTotals; to: GroupTotals }
): Promise<boolean> {
  const { db } = scope
  const [statement] = await db
    .select({
      contractTypeId: profitStatements.contractTypeId,
      state: profitStatements.state,
    })
    .from(profitStatements)
    .where(isStatement(accountId, id))
    .for("update")
  if (statement?.state !== "in_review") return false
  const moved = await db
    .update(profitGroups)
    .set({ highWater: to.highWater, total: to.total })
    .where(
      and(
        eq(profitGroups.accountId, accountId),
        eq(profitGroups.contractTypeId, statement.contractTypeId),
        eq(profitGroups.highWater, from.highWater),
        eq(profitGroups.total, from.total)
      )
    )
    .returning({ total: profitGroups.total })
  if (moved.length === 0) return false
  return move(scope, accountId, id, "in_review", "final")
}

/** Notes the invoice. False when the statement is not final, or charged already. */
export const chargeStatement = (
  scope: OperatorScope,
  accountId: string,
  id: string,
  providerInvoiceId: string
): Promise<boolean> =>
  move(scope, accountId, id, "final", "charged", { providerInvoiceId })

const isStatement = (accountId: string, id: string) =>
  and(eq(profitStatements.accountId, accountId), eq(profitStatements.id, id))

async function move(
  scope: OperatorScope,
  accountId: string,
  id: string,
  from: StatementState,
  state: StatementState,
  more: Partial<Pick<ProfitStatement, "providerInvoiceId">> = {}
): Promise<boolean> {
  const moved = await scope.db
    .update(profitStatements)
    .set({ ...more, state })
    .where(and(isStatement(accountId, id), eq(profitStatements.state, from)))
    .returning({ id: profitStatements.id })
  if (moved.length === 0) return false
  await noteForOperator(scope, {
    accountId,
    action: `statement.${state}`,
    target: id,
    detail: { ...more },
  })
  return true
}
