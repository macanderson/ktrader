/**
 * What has to be allowed from outside before anything is sold: the rights to the
 * data and the three launch gates. No row means no.
 */
import { and, asc, eq } from "drizzle-orm"

import { noteForOperator } from "./audit"
import type { Gate, SourceUse } from "./platform-words"
import { incoming } from "./rows"
import { launchGates, sourceRights } from "./schema"
import type { OperatorScope, Scope } from "./tenancy"

export interface StoredRight {
  source: string
  use: SourceUse
  /** The first moment without the right. Null when it has no end. */
  untilTs: number | null
  /** The document that gives the right. Its name, not what it says. */
  evidence: string
}

export interface StoredGate {
  gate: Gate
  open: boolean
  /** The document that allows it. Its name, not what it says. A shut gate needs none. */
  evidence: string | null
  changedBy: string
  changedTs: number
}

export async function listRights({
  db,
}: OperatorScope): Promise<StoredRight[]> {
  return db
    .select()
    .from(sourceRights)
    .orderBy(asc(sourceRights.source), asc(sourceRights.use))
}

export async function saveRight(
  scope: OperatorScope,
  right: StoredRight
): Promise<void> {
  await scope.db
    .insert(sourceRights)
    .values(right)
    .onConflictDoUpdate({
      target: [sourceRights.source, sourceRights.use],
      set: incoming(sourceRights),
    })
  await noteForOperator(scope, {
    action: "right.save",
    target: `${right.source}:${right.use}`,
    detail: { untilTs: right.untilTs, evidence: right.evidence },
  })
}

export async function removeRight(
  scope: OperatorScope,
  { source, use }: Pick<StoredRight, "source" | "use">
): Promise<void> {
  await scope.db
    .delete(sourceRights)
    .where(and(eq(sourceRights.source, source), eq(sourceRights.use, use)))
  await noteForOperator(scope, {
    action: "right.remove",
    target: `${source}:${use}`,
  })
}

/** Which gates are open. Customers may know that much. */
export async function readGates({ db }: Scope): Promise<Record<Gate, boolean>> {
  const rows = await db
    .select({ gate: launchGates.gate, open: launchGates.open })
    .from(launchGates)
  const isOpen = (gate: Gate) =>
    rows.some((row) => row.gate === gate && row.open)
  return {
    signals: isOpen("signals"),
    bots: isOpen("bots"),
    profit_share: isOpen("profit_share"),
  }
}

/** Every gate that was ever changed, with who did it and on what grounds. */
export async function listGates({ db }: OperatorScope): Promise<StoredGate[]> {
  return db.select().from(launchGates).orderBy(asc(launchGates.gate))
}

/** Opens or shuts a gate. Postgres refuses to open one without evidence. */
export async function setGate(
  scope: OperatorScope,
  { gate, open, evidence }: Pick<StoredGate, "gate" | "open" | "evidence">,
  now: number
): Promise<void> {
  await scope.db
    .insert(launchGates)
    .values({
      gate,
      open,
      evidence,
      changedBy: scope.operator.operatorId,
      changedTs: now,
    })
    .onConflictDoUpdate({
      target: launchGates.gate,
      set: incoming(launchGates),
    })
  await noteForOperator(scope, {
    action: open ? "gate.open" : "gate.shut",
    target: gate,
    detail: { evidence },
  })
}
