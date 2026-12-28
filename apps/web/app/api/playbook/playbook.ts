/**
 * Which rule of a playbook is on duty, since when, and how each one did on
 * paper. `GET /api/playbook` answers for the 15-minute windows and the card on
 * the Now page shows it. `GET /api/playbook/hourly` and the card on the Levels
 * page do the same for the hourly price levels.
 */
import { can } from "@ktrader/db"
import { loadPlaybook } from "@ktrader/live/jobs/readers"
import type { PlaybookReading } from "@ktrader/live/jobs/readers"
import { PLAYBOOKS } from "@ktrader/live/playbook"
import type { Playbook } from "@ktrader/live/playbook"
import { connection } from "next/server"

import { requestSources } from "@/app/journal/sources"
import type { Sources } from "@/app/journal/sources"
import { requireOwner } from "@/app/owner"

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
  playbook: Playbook = PLAYBOOKS.KXBTC15M
): Promise<PlaybookAnswer> {
  const reading = await loadPlaybook(store, viewer, playbook, now)
  if (!reading) return { state: "no_record", storage: store.kind }
  return {
    state: reading.duty ? "ready" : "behind",
    rules: playbook.rules.map(({ id, name }) => ({ id, name })),
    ...reading,
  }
}

const HEADERS = { "Cache-Control": "no-store" }

/** Answers the owner about one playbook. One read from file storage. */
export async function answerPlaybook(playbook: Playbook): Promise<Response> {
  await connection()
  const stranger = await requireOwner()
  if (stranger) return stranger
  try {
    const sources = await requestSources()
    if (!can(sources.viewer, "practice_bot"))
      return new Response(null, { status: 403 })
    return Response.json(await readPlaybookAnswer(sources, playbook), {
      headers: HEADERS,
    })
  } catch {
    // What a library says about a failed read is not ours to word, and may name a secret.
    return Response.json(
      {
        error:
          "The playbook's record could not be read from file storage. It is tried again in a minute.",
      },
      { status: 503, headers: HEADERS }
    )
  }
}
