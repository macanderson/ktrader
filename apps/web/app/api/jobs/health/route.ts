import { getViewer } from "@ktrader/db"
import { connection } from "next/server"

import { requireOwnerOrJob } from "../../../owner"
import { deployedJobsHealth } from "./health"

export const maxDuration = 30

/**
 * Whether the scheduled jobs do their work, and which one is late. For the owner,
 * and for a monitor that sends the secret of the scheduled jobs.
 */
export async function GET(): Promise<Response> {
  await connection()
  return (await requireOwnerOrJob()) ?? deployedJobsHealth(getViewer)
}
