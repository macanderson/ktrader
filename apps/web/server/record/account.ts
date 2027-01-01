/**
 * The record of the account: what was changed on a page besides the commands of a bot.
 * `record.ts` keeps it. The list of bots has a log of its own (`app/api/bots/list-log.ts`).
 */
import type { ChangeName } from "@ktrader/capabilities/registry"
import type { DocumentStore, Viewer } from "@ktrader/db"

import type { Answer } from "../http"
import { logError } from "../log"

import { type AgentGiver, givenFields, type Giver } from "./giver"
import { append, noteHead } from "./record"

/**
 * The changes that a page can make and that are neither a command of a bot nor a change of
 * the list of bots. `parity.test.ts` fails when the address of one does not use `recorded`.
 */
export const ON_RECORD = [
  "settings_save",
  "agent_settings_save",
  "own_price_save",
  "rule_commit",
  "rule_delete",
  "strategy_delete",
  "strategy_restore",
  "bot_run_delete",
] as const satisfies readonly ChangeName[]
export type OnRecord = (typeof ON_RECORD)[number]

export const isOnRecord = (name: string): name is OnRecord =>
  (ON_RECORD as readonly string[]).includes(name)

export const accountRecord = ({ userId }: Viewer): string =>
  `bot/${userId}/account-record/`

interface RecordTools {
  viewer: Viewer
  store: DocumentStore
  now: () => number
  newId: () => string
}

/**
 * Writes a change down, makes it, and writes down what came of it. `input` is what was sent:
 * never a key or a password.
 *
 * A change is made also when it cannot be written down, as a stop of a bot is: a record that
 * cannot be read must not keep the owner out of the settings. The log of the server says so.
 */
export async function recorded<A extends Answer<unknown>>(
  { viewer, store, now, newId }: RecordTools,
  by: Giver | AgentGiver,
  capability: OnRecord,
  input: unknown,
  work: () => Promise<A>
): Promise<A> {
  // It would be gone with the process.
  if (store.kind === "memory") return work()
  const folder = accountRecord(viewer)
  const id = newId()
  const isWritten = await append(store, folder, {
    kind: "change",
    id,
    ts: now(),
    userId: viewer.userId,
    ...givenFields(by, viewer.userId),
    capability,
    input,
  })
    .then((written) => {
      if (written.state === "damaged")
        throw new Error(`${written.name} cannot be read.`)
      return true
    })
    .catch((error: unknown) => {
      logError(`writing down the change "${capability}"`, error)
      return false
    })
  const end = async (outcome: object): Promise<void> => {
    if (!isWritten) return
    try {
      await append(store, folder, { kind: "outcome", id, ts: now(), outcome })
      await noteHead(store, folder)
    } catch (error) {
      logError("writing down what came of a change", error)
    }
  }
  let answer: A
  try {
    answer = await work()
  } catch (error) {
    await end({ kind: "failed", ts: now() })
    throw error
  }
  await end(
    answer.ok
      ? { kind: "done", ts: now() }
      : { kind: "refused", ts: now(), problem: answer.refusal.error }
  )
  return answer
}
