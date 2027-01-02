import { readJob } from "../../../../../server/capabilities/backtest-jobs"
import { route } from "../../../../../server/http"

import { jobContext } from "../context"

/** How a test on the server stands, and its result once it is over. */
export const GET = route({ feature: "backtest" }, async ({ viewer, params }) =>
  readJob(params.run ?? "", await jobContext(viewer))
)
