import { requireUser } from "../../../owner"

import { startRun } from "../../../../lib/backtest/server/service"

import { answer, bodyOf, refuseOtherSite } from "../tools"

/** Counts a run and answers with what it may load. The lock is decided here. */
export async function POST(request: Request): Promise<Response> {
  const viewer = await requireUser()
  if (viewer instanceof Response) return viewer
  const otherSite = refuseOtherSite(request)
  if (otherSite) return otherSite
  const body = await bodyOf(request)
  return answer(request, (tools) => startRun(tools, body))
}
