/**
 * What the shepherd knows before it asks for anything: how everything stands, read through
 * the capabilities that it has as tools as well. All parts are read at once. One that cannot
 * be read says why, and the wake goes on without it.
 */
import type { ReaderName } from "@ktrader/capabilities/registry"
import type { Clock } from "@ktrader/live/clock"

import type { Asker } from "../capabilities/invoke"

import { askCapability, type Told } from "./ask"
import type { BriefPart } from "./store"

/** In the order in which the model reads them. */
const PARTS: readonly { capability: ReaderName; input: object }[] = [
  { capability: "accounts_read", input: {} },
  { capability: "bots_list", input: {} },
  // The first two bots. They always stay on the list, and any other one is a question away.
  { capability: "bot_status", input: { bot: "real" } },
  { capability: "bot_status", input: { bot: "paper" } },
  { capability: "strategies_list", input: {} },
  { capability: "watch_read", input: { days: 7 } },
  { capability: "candidates_list", input: {} },
  // What the search for strategies found, and which candidate of it lacks a paper bot.
  { capability: "search_read", input: {} },
  { capability: "system_health", input: {} },
  { capability: "approvals_list", input: {} },
  // What it had built, and whether the server for it is ready.
  { capability: "coding_list", input: {} },
  { capability: "shepherd_read", input: { most: 3 } },
]
/** A slow part must not take the time of the model. */
const PART_MS = 60_000

const LATE: Told = {
  ok: false,
  text: `It did not answer within ${PART_MS / 1_000} seconds. Ask for it again when it is needed.`,
  misused: false,
}

export const readBrief = (asker: Asker, clock: Clock): Promise<BriefPart[]> =>
  Promise.all(
    PARTS.map(
      ({ capability, input }) =>
        new Promise<BriefPart>((resolve) => {
          const tell = ({ ok, text }: Told): void =>
            resolve({ capability, input, ok, text })
          const cancel = clock.after(PART_MS, () => tell(LATE))
          void askCapability(capability, input, asker).then((told) => {
            cancel()
            tell(told)
          })
        })
    )
  )
