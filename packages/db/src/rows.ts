/** Small helpers for reading and writing many rows. */
import { getTableColumns, type SQL, sql } from "drizzle-orm"
import type { PgTable } from "drizzle-orm/pg-core"

/** Postgres takes 65,535 values in one statement. This many rows of any table fit. */
export const ROWS_AT_ONCE = 500

export function chunks<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size)
  )
}

/** For `onConflictDoUpdate`: every column takes the value of the row that was about to be inserted. */
export const incoming = (table: PgTable): Record<string, SQL> =>
  Object.fromEntries(
    Object.entries(getTableColumns(table)).map(([key, column]) => [
      key,
      sql`excluded.${sql.identifier(column.name)}`,
    ])
  )

export function omit<T extends object, K extends keyof T>(
  source: T,
  ...names: K[]
): Omit<T, K> {
  const rest = { ...source }
  for (const name of names) Reflect.deleteProperty(rest, name)
  return rest
}
