import { PLAYBOOKS } from "@ktrader/live/playbook"
import { connection } from "next/server"

import { requireOwner } from "../../../owner"
import { answerPlaybook } from "../playbook"

/** Which rule for the hourly price levels is on duty, since when, and how each one did on paper. */
export async function GET(): Promise<Response> {
  await connection()
  const stranger = await requireOwner()
  if (stranger) return stranger
  return answerPlaybook(PLAYBOOKS.KXBTCD)
}
