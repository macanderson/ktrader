import { route } from "../../../../server/http"

import { deployedJobsHealth } from "./health"

export const maxDuration = 30

/**
 * Whether the scheduled jobs do their work, and which one is late. For the owner,
 * and for a monitor that sends the secret of the scheduled jobs.
 */
export const GET = route(
  { feature: "signed_in", monitors: true },
  ({ viewer }) => deployedJobsHealth(() => Promise.resolve(viewer))
)
