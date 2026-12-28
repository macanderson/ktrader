import { getDocuments, getViewer } from "@ktrader/db"
import { connection } from "next/server"
import { readHealth } from "recorder/shift"

import { readKey } from "../../cron/cron"
import { requireOwnerOrJob } from "../../../owner"
import { createHealth } from "./health"

export const maxDuration = 30

const health = createHealth({
  viewer: getViewer,
  key: readKey,
  store: getDocuments,
  read: readHealth,
  env: process.env,
  now: () => Date.now(),
})

/**
 * How the recorder is doing: the shifts and the packer, or the server. For the owner, and for a
 * monitor that sends the secret of the scheduled jobs.
 */
export async function GET(): Promise<Response> {
  await connection()
  return (await requireOwnerOrJob()) ?? health()
}
