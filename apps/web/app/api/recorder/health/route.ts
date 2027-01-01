import { route } from "../../../../server/http"

import { deployedRecorderHealth } from "./health"

export const maxDuration = 30

/**
 * How the recorder is doing: the shifts and the packer, or the server. For the owner, and for a
 * monitor that sends the secret of the scheduled jobs.
 */
export const GET = route({ feature: "signed_in", monitors: true }, () =>
  deployedRecorderHealth()
)
