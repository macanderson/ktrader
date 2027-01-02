/**
 * A change that is one piece of work in the database. `prepare` does all of it in a
 * transaction that is then taken back. So whatever would refuse the change refuses it there,
 * with its own reason, before the log of changes has an entry, and no rule stands twice.
 */
import type { ChangeName, InputOf } from "@ktrader/capabilities/registry"
import type { Db } from "@ktrader/db"

import type { Answer } from "../http"
import { clipped, registryDb } from "./experiments-read"
import type { Change, ChangeContext, Plan } from "./handler"

const TAKEN_BACK = new Error("The rehearsal of a change is taken back.")

/** What `work` answers. What it writes stays when `keeps` says so of the answer. */
async function inTransaction<T>(
  db: Db,
  work: (tx: Db) => Promise<Answer<T>>,
  keeps: (answer: Answer<T>) => boolean
): Promise<Answer<T>> {
  const said: Answer<T>[] = []
  await db
    .transaction(async (tx) => {
      const answer = await work(tx)
      said.push(answer)
      if (!keeps(answer)) throw TAKEN_BACK
    })
    .catch((error: unknown) => {
      if (error !== TAKEN_BACK) throw error
    })
  return said[0] as Answer<T>
}

/** Nothing that `work` writes stays. */
export const rehearsed = <T>(db: Db, work: (tx: Db) => Promise<Answer<T>>) =>
  inTransaction(db, work, () => false)

/** All that `work` writes stays, or nothing when it refuses. */
export const allOrNothing = <T>(db: Db, work: (tx: Db) => Promise<Answer<T>>) =>
  inTransaction(db, work, ({ ok }) => ok)

/** The most of one field in the log of changes. The input beside it has all of it. */
const MOST_SHOWN = 600

/** What was sent, field by field, under the name of each field: `RESEARCH_LOG` goes by these names. */
export const sentFields = (input: object): Plan["details"] =>
  Object.entries(input).flatMap(([label, value]: [string, unknown]) =>
    value === undefined || value === null
      ? []
      : [
          {
            label,
            value: clipped(
              typeof value === "string" ? value : JSON.stringify(value),
              MOST_SHOWN
            ),
          },
        ]
  )

export const databaseChange = <Name extends ChangeName>({
  summary,
  next,
  work,
}: {
  summary: string
  next: (input: InputOf<Name>, done: string) => string
  /** Does it and says in a sentence or two what came of it. It runs twice, and the first time is taken back. */
  work(
    db: Db,
    input: InputOf<Name>,
    context: ChangeContext
  ): Promise<Answer<string>>
}): Change<Name> => ({
  next,
  async prepare(input, context) {
    const db = await registryDb(context)
    if (!db.ok) return db
    const answer = await rehearsed(db.value, (tx) => work(tx, input, context))
    return answer.ok
      ? { ok: true, value: { summary, details: sentFields(input) } }
      : answer
  },
  async run(input, context) {
    const db = await registryDb(context)
    return db.ok ? allOrNothing(db.value, (tx) => work(tx, input, context)) : db
  },
})
