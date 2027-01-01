/** Who made a change, as the record keeps it (`record.ts`). */
import type { WayIn } from "@ktrader/capabilities/approval"
import { isId, isText, oneOf, orNull, shape } from "@ktrader/db/check"
import type { Check } from "@ktrader/db/check"

import type { GivenBy } from "../../app/bot/api"

/** How a change is made today: by the owner on a page, or by an agent. */
export type Giver = "page" | WayIn

/** An agent that makes a change through a capability. */
export interface AgentGiver {
  via: WayIn
  agentId: string
  /** The id of its entry in the log of changes (`server/capabilities/store.ts`). Null when it has none. */
  change: string | null
}

export const isGivenBy: Check<GivenBy> = (value): value is GivenBy =>
  isPerson(value) || isAgent(value)
const isPerson = shape<Extract<GivenBy, { kind: "person" }>>({
  kind: oneOf({ person: true }),
  userId: isId,
})
const isAgent = shape<Extract<GivenBy, { kind: "agent" }>>({
  kind: oneOf({ agent: true }),
  agentId: isText,
  change: orNull(isId),
})

/** The word for how a change was made. */
export const wayOf = (by: Giver | AgentGiver): Giver =>
  typeof by === "string" ? by : by.via

/** The two fields of a line that say who it was. None when nobody said. */
export function givenFields(
  by: Giver | AgentGiver | undefined,
  userId: string
): { by?: Giver; caller?: GivenBy } {
  if (by === undefined) return {}
  if (by === "page") return { by, caller: { kind: "person", userId } }
  const { via, agentId, change } =
    typeof by === "string" ? { via: by, agentId: by, change: null } : by
  return { by: via, caller: { kind: "agent", agentId, change } }
}
