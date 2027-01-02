import { randomUUID } from "node:crypto"

import { route } from "../../../server/http"
import { recorded } from "../../../server/record/account"
import {
  changeSharing,
  isSharingAsked,
  readSharing,
  type SharingTools,
} from "../../../server/sharing/owner"
import { storageOf } from "../../../server/storage"
import { botTools } from "../bot/tools"

const toolsOf = (viewer: SharingTools["viewer"]) => ({
  ...storageOf(viewer),
  now: () => Date.now(),
  newId: randomUUID,
  bots: async () => ({
    paper: await botTools("paper", viewer),
    real: await botTools("real", viewer),
  }),
})

/** Every strategy with who may use it and who does. */
export const GET = route({ feature: "system" }, ({ viewer }) =>
  readSharing(toolsOf(viewer))
)

/** Says who may use one strategy from now on. No bot is changed. */
export const POST = route(
  { feature: "system", changes: true, body: isSharingAsked },
  ({ viewer, body }) => {
    const tools = toolsOf(viewer)
    return recorded(tools, "page", "strategy_share", body, () =>
      changeSharing(tools, body)
    )
  }
)
