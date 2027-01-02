/**
 * Whether a ticket of the factory waits for the shepherd (docs/factory.md, "Who works"). Asking also tells the factory that
 * the shepherd is there, unless the next ticket is one that no wake would begin for. The wake takes the ticket itself, as
 * every worker does.
 */
import { pickTicket } from "@ktrader/core/factory/loop-pick"
import { WORKERS } from "@ktrader/core/factory/workers"
import { NO_FACTORY_LEDGER, readFactory } from "@ktrader/db/factory-ledger"
import { readFactorySettings } from "@ktrader/live/factory-loop/settings"
import { sawWorker } from "@ktrader/live/factory-loop/workers"

import type { Tools } from "../capabilities/tools"
import { logError } from "../log"

import { isResting, type ShepherdState, type WaitingTicket } from "./wake"

/** As `agentOf` names it: its way in. */
const NAME = "shepherd"

/** Null when none may go out to it, and when nobody can tell: a day and an alarm wake it all the same. */
export async function ticketFor(
  { store, now, openDb }: Pick<Tools, "store" | "now" | "openDb">,
  state: ShepherdState
): Promise<WaitingTicket | null> {
  try {
    const settings = await readFactorySettings(store)
    if (!settings.isOn) return null
    const db = await openDb()
    if (!db) return null
    const can = WORKERS.shepherd
    const view = await readFactory(db, now())
    if (view === NO_FACTORY_LEDGER) return null
    const next = pickTicket(view, settings, undefined, { name: NAME, can })
    const ticket = next && { id: next.id, run: next.body.runs + 1 }
    // `factory_take` would give it this one again. Counted as there, the factory would wait for it all that time.
    if (ticket && isResting(state, ticket, now())) return null
    await sawWorker(
      store,
      { name: NAME, kind: "shepherd", jobs: [...can.jobs] },
      now()
    )
    return ticket
  } catch (error) {
    logError("looking for a ticket of the factory for the shepherd", error)
    return null
  }
}
