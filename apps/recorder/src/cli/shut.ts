import { sealedAfter } from "@ktrader/live/jobs/seal"

import { HOUR, hourStart } from "../format"

/** Whether an hour of a stream holds markets that are sealed for agents. Nobody at a terminal opens it. */
export const isShut = (stream: string, hour: string): boolean =>
  hourStart(hour) + HOUR > sealedAfter(stream, "agent")
