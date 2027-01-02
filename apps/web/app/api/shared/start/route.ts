import { randomUUID } from "node:crypto"

import { route } from "../../../../server/http"
import { recorded } from "../../../../server/record/account"
import {
  isSharedStartAsked,
  startShared,
} from "../../../../server/sharing/member"
import { storageOf } from "../../../../server/storage"

/** Starts the bot of whoever asks on a strategy that is shared with them. */
export const POST = route(
  { feature: "shared_strategies", changes: true, body: isSharedStartAsked },
  ({ viewer, body }) => {
    const tools = {
      viewer,
      store: storageOf(viewer).store,
      now: () => Date.now(),
      newId: randomUUID,
    }
    return recorded(tools, "page", "shared_strategy_start", body, () =>
      startShared(tools, body)
    )
  }
)
