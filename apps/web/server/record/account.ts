/**
 * The record of the account: every change but the commands of a bot (`app/api/bot/audit.ts`)
 * and the changes of the list of bots (`app/api/bots/list-log.ts`), which have records of
 * their own. `record.ts` keeps all three.
 *
 * WHY THE AGENT'S ID IS HERE and not in the log of changes (`capabilities/store.ts`): that
 * log refuses an entry with a field it does not know, so an app that is taken back to an
 * older version would close it, and no agent could change anything. `caller.change` joins them.
 */
import type { ChangeName } from "@ktrader/capabilities/registry"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { tenantFolder } from "@ktrader/db/tenant-documents"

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
  "gap_scan_switch",
  "strategy_share",
  "shared_strategy_start",
  "shared_strategy_stop",
  "user_add",
  "user_invite_again",
  "user_rename",
  "user_switch_off",
  "user_switch_on",
] as const satisfies readonly ChangeName[]
export type OnRecord = (typeof ON_RECORD)[number]

export const isOnRecord = (name: string): name is OnRecord =>
  (ON_RECORD as readonly string[]).includes(name)

export const accountRecord = (viewer: Viewer): string =>
  `${tenantFolder("bot", viewer)}account-record/`

interface RecordTools {
  viewer: Viewer
  store: DocumentStore
  now: () => number
  newId: () => string
}

/** Whether a change writes its line in the record of a bot or of the list of bots. `only-grows.test.ts` holds it. */
export const hasOtherRecord = (name: ChangeName): boolean =>
  name.startsWith("bot_") && !isOnRecord(name)

/**
 * Writes a change down, makes it, and writes down what came of it. `input` is what was sent:
 * never a key or a password. Left out, the log of changes alone has it.
 *
 * A change is made also when it cannot be written down, as a stop of a bot is: a record that
 * cannot be read must not keep the owner out of the settings. The log of the server says so.
 */
export async function recorded<A extends Answer<unknown>>(
  { viewer, store, now, newId }: RecordTools,
  by: Giver | AgentGiver,
  capability: ChangeName,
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
