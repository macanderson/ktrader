/**
 * Which rule of the playbook is on duty, since when, and how each one did on
 * paper: what `GET /api/playbook` answers and the card on the Now page shows.
 */
import {
  PLAYBOOK_RULES,
  PLAYBOOK_SETTINGS,
} from "@ktrader/core/playbook/defaults"
import { loadPlaybook } from "@ktrader/live/jobs/readers"
import type { PlaybookReading } from "@ktrader/live/jobs/readers"
import type { Playbook } from "@ktrader/live/playbook"

import type { Sources } from "@/app/journal/sources"

/** The rules the minute job follows on paper. */
export const PLAYBOOK: Playbook = {
  rules: PLAYBOOK_RULES,
  settings: PLAYBOOK_SETTINGS,
}

export type PlaybookAnswer =
  | {
      /** Nothing has been followed on paper yet. */
      state: "no_record"
      /** Where the record would be kept. `memory` forgets it, so the job does not start one. */
      storage: Sources["store"]["kind"]
    }
  | ({
      /** `behind` while a result that is out has not been counted: nobody trades then. */
      state: "ready" | "behind"
      /** Every rule by name, for the ids in the rest of the answer. */
      rules: { id: string; name: string }[]
    } & PlaybookReading)

export async function readPlaybookAnswer(
  { store, viewer, now }: Sources,
  playbook: Playbook = PLAYBOOK
): Promise<PlaybookAnswer> {
  const reading = await loadPlaybook(store, viewer, playbook, now)
  if (!reading) return { state: "no_record", storage: store.kind }
  return {
    state: reading.duty ? "ready" : "behind",
    rules: playbook.rules.map(({ id, name }) => ({ id, name })),
    ...reading,
  }
}
