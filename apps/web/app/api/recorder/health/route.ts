import { connection } from "next/server"

import { requireOwnerOrJob } from "../../../owner"
import { deployedRecorderHealth } from "./health"

export const maxDuration = 30

/**
 * How the recorder is doing: the shifts and the packer, or the server. For the owner, and for a
 * monitor that sends the secret of the scheduled jobs.
 */
export async function GET(): Promise<Response> {
  await connection()
  return (await requireOwnerOrJob()) ?? deployedRecorderHealth()
}
