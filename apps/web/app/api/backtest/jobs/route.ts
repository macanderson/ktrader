import { startJob } from "../../../../server/capabilities/backtest-jobs"
import { route } from "../../../../server/http"

import { jobContext } from "./context"

/** The test goes on in the function that answered, so it gets all the time there is. */
export const maxDuration = 800

/** Starts a test that the server runs by itself. It counts as a try like one in the browser. */
export const POST = route(
  { feature: "backtest", changes: true },
  async ({ viewer, body }) => startJob(body, await jobContext(viewer))
)
