import { randomUUID } from "node:crypto"

import { route } from "../../../../server/http"
import { recorded } from "../../../../server/record/account"
import { stopShared } from "../../../../server/sharing/member"
import { storageOf } from "../../../../server/storage"

/** Stops the bot of whoever asks. Nothing holds it up: no limit, and no question of what is shared. */
export const POST = route(
  { feature: "shared_strategies", changes: true },
  ({ viewer }) => {
    const tools = {
      viewer,
      store: storageOf(viewer).store,
      now: () => Date.now(),
      newId: randomUUID,
    }
    return recorded(tools, "page", "shared_strategy_stop", {}, () =>
      stopShared(tools)
    )
  }
)
