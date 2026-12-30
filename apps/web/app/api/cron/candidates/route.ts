import { runCandidates } from "@ktrader/live/jobs/candidates"

import { cronJob } from "../cron"

/** A judge that is far behind replays many days in one run. A run that is cut off carries on in the next. */
export const maxDuration = 800

/** Twice an hour, mostly with nothing to do: replays the candidate rules on the days that the history job has saved since. */
export const GET = cronJob("candidates", maxDuration, runCandidates)
