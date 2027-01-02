/**
 * The rows that no single tenant may see: who belongs to an address, and the list of users. Only
 * this file opens them, for the sign-in, which does not know yet who asks, and for the super user's own
 * list. Each use leaves a line with its reason in the audit log.
 */
import { getDb } from "@ktrader/db"
import { type OperatorScope, withOperator } from "@ktrader/db/tenancy"

/** @param why For whoever reads the audit log. Never an address, a name or a link. */
export type AsOperator = <T>(
  why: string,
  work: (scope: OperatorScope) => Promise<T>
) => Promise<T>

export class StoreError extends Error {
  constructor(
    why: string,
    readonly code: string
  ) {
    super(`The database could not ${why} (${code}).`)
  }
  /** Something with the same id or address is there already. */
  get isTaken(): boolean {
    return this.code === "23505"
  }
}

/** @param operatorId Who it is done for: `sign-in`, or the id of the super user. */
export const asOperator =
  (operatorId: string): AsOperator =>
  async (why, work) => {
    try {
      return await withOperator(
        { operatorId },
        why,
        work,
        (await getDb()) ?? undefined
      )
    } catch (error) {
      // A query that failed says its values, so an address or a name, and the error goes into the log.
      throw new StoreError(why, codeOf(error))
    }
  }

/** The code of Postgres, such as 23505 for what is there already, or the kind of the error. */
function codeOf(error: unknown): string {
  if (!(error instanceof Error)) return "unknown"
  const cause = error.cause ?? error
  return typeof cause === "object" &&
    "code" in cause &&
    typeof cause.code === "string"
    ? cause.code
    : error.name
}
