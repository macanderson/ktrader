import { connection } from "next/server"

import { requireOwner } from "../../../owner"

import { inRequest, whereOf } from "../../../../server/log"
import { deployedCheck } from "./check"

export const maxDuration = 45

/** Tells the owner whether the saved Kalshi key works from this deployment. Reports facts, never values. */
export async function GET(request: Request): Promise<Response> {
  await connection()
  const stranger = await requireOwner()
  if (stranger) return stranger
  return inRequest(whereOf(request), deployedCheck)
}
