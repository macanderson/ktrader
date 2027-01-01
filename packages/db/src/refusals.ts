/**
 * What an error of Postgres means to the Lab's store (`experiments.ts`,
 * `experiment-readings.ts`, `experiment-steps.ts`, `strategies.ts`).
 */
import { sqlState } from "./client"

/** "No such table" and "no such column": the migration that makes it has not run yet. */
const NOT_THERE: readonly (string | null)[] = ["42P01", "42703"]

/** What `work` answers, or `answer` in a database from before the migration that it needs. */
export const unlessMissing = <T, A extends string>(
  work: Promise<T>,
  answer: A
): Promise<T | A> =>
  work.catch((error: unknown) => {
    if (NOT_THERE.includes(sqlState(error))) return answer
    throw error
  })

/** The name of the constraint, or of the rule of a trigger, that refused a row. Null for any other error. */
export function ruleBrokenBy(error: unknown): string | null {
  for (let e = error; e instanceof Error; e = e.cause)
    if ("constraint" in e && typeof e.constraint === "string")
      return e.constraint
  return null
}
