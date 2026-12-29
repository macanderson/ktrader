import { requireOwner } from "../../../owner"

import { startRun } from "../../../../lib/backtest/server/service"

import { answer, bodyOf, refuseOtherSite } from "../tools"

/** Counts a run and answers with what it may load. The lock is decided here. */
export async function POST(request: Request): Promise<Response> {
  const stranger = await requireOwner()
  if (stranger) return stranger
  const otherSite = refuseOtherSite(request)
  if (otherSite) return otherSite
  const body = await bodyOf(request)
  return answer(request, (tools) => startRun(tools, body))
}
