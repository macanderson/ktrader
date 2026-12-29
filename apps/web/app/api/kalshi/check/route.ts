import { environmentVault, getViewer } from "@ktrader/db/viewer"
import { checkConnection } from "@ktrader/kalshi/check"
import { connection } from "next/server"

import { requireOwner } from "../../../owner"

import { inRequest, whereOf } from "../../../../server/log"
import { createCheck } from "./check"

export const maxDuration = 45

/** Tells the owner whether the saved Kalshi key works from this deployment. Reports facts, never values. */
export async function GET(request: Request): Promise<Response> {
  await connection()
  const stranger = await requireOwner()
  if (stranger) return stranger
  const check = createCheck({
    viewer: getViewer,
    vault: environmentVault(),
    connect: (credentials) => checkConnection(credentials),
    where: {
      region: process.env.VERCEL_REGION ?? "local",
      environment: process.env.VERCEL_ENV ?? "local",
    },
  })
  return inRequest(whereOf(request), check)
}
