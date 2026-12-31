import { runShepherd } from "../../../../server/shepherd/job"

import { cronJob } from "../cron"

/** A wake asks a model many times, and stops by itself before this is over. */
export const maxDuration = 800

/** Four times an hour, mostly with nothing to do: wakes the shepherd for a new day or an alarm of the watch. */
export const GET = cronJob("shepherd", maxDuration, runShepherd)
