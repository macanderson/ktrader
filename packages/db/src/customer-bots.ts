/**
 * Customers' bots and what each of them has to remember.
 *
 * One process runs a bot at a time. It holds a lease, and every save names the
 * version it read: when that has moved on, somebody else took over, and the save
 * is refused. What is in a body is only a claim until the caller's check has
 * looked at it.
 */
import type {
  RiskLimits,
  RunMode,
  SignalEntry,
  SignalHead,
} from "@ktrader/core"
import {
  and,
  asc,
  eq,
  getTableColumns,
  getTableName,
  gt,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm"
import type { PgTable } from "drizzle-orm/pg-core"

import { isSignalEntry, NO_SIGNALS, SignalConflict } from "./bot-signals"
import type { Check } from "./check"
import type { BotPlace, BotStrategy } from "./platform-words"
import { chunks, incoming, omit, ROWS_AT_ONCE } from "./rows"
import { botControl, bots, botSignalLog, botState, botStatus } from "./schema"
import type { OperatorScope, Within } from "./tenancy"

export interface Bot {
  accountId: string
  id: string
  contractTypeId: string
  /** Null for a bot that only trades on paper. */
  connectionId: string | null
  mode: RunMode
  limits: RiskLimits
  /** Null until the customer has chosen what it trades. */
  plan: BotStrategy | null
  state: BotPlace
}

export async function listBots({ db, accountId }: Within): Promise<Bot[]> {
  return db
    .select()
    .from(bots)
    .where(eq(bots.accountId, accountId))
    .orderBy(asc(bots.id))
}

/** Every bot that is not put away, of every account. This is the list the workers share out. */
export async function listActiveBots({ db }: OperatorScope): Promise<Bot[]> {
  return db
    .select()
    .from(bots)
    .where(eq(bots.state, "active"))
    .orderBy(asc(bots.accountId), asc(bots.id))
}

export async function readBot(
  { db, accountId }: Within,
  id: string
): Promise<Bot | null> {
  const [row] = await db
    .select()
    .from(bots)
    .where(and(eq(bots.accountId, accountId), eq(bots.id, id)))
  return row ?? null
}

/** Creates or changes a bot. One that is put away keeps its history. */
export async function saveBot(
  { db, accountId }: Within,
  bot: Omit<Bot, "accountId">
): Promise<void> {
  await db
    .insert(bots)
    .values({ ...bot, accountId })
    .onConflictDoUpdate({
      target: [bots.accountId, bots.id],
      set: incoming(bots),
    })
}

/* What it has to remember */

export interface Remembered<T> {
  version: number
  /** The process that runs it. Null while nobody does. */
  holder: string | null
  leaseUntil: number
  body: T
}

/** Null when it has never run. Throws when what is there cannot be read: a bot must not start over by accident. */
export async function readState<T>(
  { db, accountId }: Within,
  botId: string,
  check: Check<T>
): Promise<Remembered<T> | null> {
  const [row] = await db
    .select()
    .from(botState)
    .where(and(eq(botState.accountId, accountId), eq(botState.botId, botId)))
  if (!row) return null
  const { version, holder, leaseUntil, body } = row
  return {
    version,
    holder,
    leaseUntil,
    body: checked(botState, botId, body, check),
  }
}

/**
 * Takes the lease when it is free, run out or this process's own already. The
 * version moves on, so whoever had it before cannot save any more. Null when
 * another process has it.
 *
 * @param first What a bot that never ran remembers.
 */
export async function takeLease<T>(
  { db, accountId }: Within,
  botId: string,
  { holder, now, until }: { holder: string; now: number; until: number },
  first: T,
  check: Check<T>
): Promise<Remembered<T> | null> {
  const [row] = await db
    .insert(botState)
    .values({
      accountId,
      botId,
      version: 1,
      holder,
      leaseUntil: until,
      body: first,
    })
    .onConflictDoUpdate({
      target: [botState.accountId, botState.botId],
      set: {
        version: sql`${botState.version} + 1`,
        holder,
        leaseUntil: until,
      },
      setWhere: or(
        isNull(botState.holder),
        eq(botState.holder, holder),
        lte(botState.leaseUntil, now)
      ),
    })
    .returning({ version: botState.version, body: botState.body })
  if (!row) return null
  return {
    version: row.version,
    holder,
    leaseUntil: until,
    body: checked(botState, botId, row.body, check),
  }
}

/** Saves and keeps the lease until `until`. Returns the new version, or null when somebody else has taken over. */
export async function saveState(
  { db, accountId }: Within,
  botId: string,
  {
    version,
    holder,
    until,
    body,
  }: { version: number; holder: string; until: number; body: unknown }
): Promise<number | null> {
  const [row] = await db
    .update(botState)
    .set({ version: version + 1, leaseUntil: until, body })
    .where(
      and(
        eq(botState.accountId, accountId),
        eq(botState.botId, botId),
        eq(botState.version, version),
        eq(botState.holder, holder)
      )
    )
    .returning({ version: botState.version })
  return row?.version ?? null
}

/** Gives the lease back, so that the next process need not wait for its end. */
export async function releaseLease(
  { db, accountId }: Within,
  botId: string,
  holder: string
): Promise<void> {
  await db
    .update(botState)
    .set({ holder: null })
    .where(
      and(
        eq(botState.accountId, accountId),
        eq(botState.botId, botId),
        eq(botState.holder, holder)
      )
    )
}

/* What it says about itself */

/** A status that is older than the one there is left out. */
export async function writeStatus(
  { db, accountId }: Within,
  botId: string,
  { ts, body }: { ts: number; body: unknown }
): Promise<void> {
  await db
    .insert(botStatus)
    .values({ accountId, botId, ts, body })
    .onConflictDoUpdate({
      target: [botStatus.accountId, botStatus.botId],
      set: incoming(botStatus),
      setWhere: sql`excluded.ts >= ${botStatus.ts}`,
    })
}

export async function readStatus<T>(
  { db, accountId }: Within,
  botId: string,
  check: Check<T>
): Promise<{ ts: number; body: T } | null> {
  const [row] = await db
    .select()
    .from(botStatus)
    .where(and(eq(botStatus.accountId, accountId), eq(botStatus.botId, botId)))
  return row
    ? { ts: row.ts, body: checked(botStatus, botId, row.body, check) }
    : null
}

/* What the customer wants from it */

/** Null means off: nobody has said anything yet. */
export async function readControl<T>(
  { db, accountId }: Within,
  botId: string,
  check: Check<T>
): Promise<{ version: number; updatedTs: number; body: T } | null> {
  const [row] = await db
    .select()
    .from(botControl)
    .where(
      and(eq(botControl.accountId, accountId), eq(botControl.botId, botId))
    )
  return row
    ? {
        version: row.version,
        updatedTs: row.updatedTs,
        body: checked(botControl, botId, row.body, check),
      }
    : null
}

/**
 * Saves what the customer wants. `version` is the one that was read, null when
 * there was none. Returns the new version, or null when it has moved on: read it
 * again, and ask again.
 */
export async function saveControl(
  { db, accountId }: Within,
  botId: string,
  { version, body }: { version: number | null; body: unknown },
  now: number
): Promise<number | null> {
  const [row] =
    version === null
      ? await db
          .insert(botControl)
          .values({ accountId, botId, version: 1, updatedTs: now, body })
          .onConflictDoNothing()
          .returning({ version: botControl.version })
      : await db
          .update(botControl)
          .set({ version: version + 1, updatedTs: now, body })
          .where(
            and(
              eq(botControl.accountId, accountId),
              eq(botControl.botId, botId),
              eq(botControl.version, version)
            )
          )
          .returning({ version: botControl.version })
  return row?.version ?? null
}

/* Its signal log: see bot-signals.ts for the chain */

/**
 * Adds lines at the end. They follow each other without a gap. Safe to repeat: a
 * line that is there already is left alone. Another line under the same number
 * throws `SignalConflict`, and so does a gap.
 */
export async function appendLog(
  { db, accountId }: Within,
  botId: string,
  entries: readonly SignalEntry[]
): Promise<void> {
  const [first] = entries
  if (!first) return
  const hashesAt = async (seqs: number[]): Promise<Map<number, string>> => {
    const there = await db
      .select({ seq: botSignalLog.seq, hash: botSignalLog.hash })
      .from(botSignalLog)
      .where(and(isLogOf(accountId, botId), inArray(botSignalLog.seq, seqs)))
    return new Map(there.map(({ seq, hash }) => [seq, hash]))
  }

  const last = first.seq - 1
  let before: SignalHead = NO_SIGNALS
  if (last !== NO_SIGNALS.seq)
    // Nothing has an empty hash, so a line that is not there never fits.
    before = { seq: last, hash: (await hashesAt([last])).get(last) ?? "" }
  for (const entry of entries) {
    if (entry.seq !== before.seq + 1 || entry.prev !== before.hash)
      throw new SignalConflict(entry.seq)
    before = entry
  }
  for (const rows of chunks(entries, ROWS_AT_ONCE)) {
    await db
      .insert(botSignalLog)
      .values(rows.map((entry) => ({ ...entry, accountId, botId })))
      .onConflictDoNothing()
    const hashes = await hashesAt(rows.map(({ seq }) => seq))
    for (const { seq, hash } of rows)
      if (hashes.get(seq) !== hash) throw new SignalConflict(seq)
  }
}

const isLogOf = (accountId: string, botId: string) =>
  and(eq(botSignalLog.accountId, accountId), eq(botSignalLog.botId, botId))

/** Lines in order, from the one after `after`. `checkSignals` proves the chain. */
export async function readLog(
  { db, accountId }: Within,
  botId: string,
  { after = 0, limit = ROWS_AT_ONCE }: { after?: number; limit?: number } = {}
): Promise<SignalEntry[]> {
  const rows = await db
    .select(omit(getTableColumns(botSignalLog), "accountId", "botId"))
    .from(botSignalLog)
    .where(and(isLogOf(accountId, botId), gt(botSignalLog.seq, after)))
    .orderBy(asc(botSignalLog.seq))
    .limit(limit)
  return rows.map((row: { seq: number }) => {
    const { seq } = row
    if (!isSignalEntry(row)) throw new SignalConflict(seq)
    return row
  })
}

function checked<T>(
  table: PgTable,
  botId: string,
  body: unknown,
  check: Check<T>
): T {
  if (check(body)) return body
  throw new Error(
    `What ${getTableName(table)} has for bot ${botId} is damaged.`
  )
}
