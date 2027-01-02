import { requireUser } from "../../../../../owner"

import { finishRun } from "../../../../../../lib/backtest/server/service"

import { answer, bodyOf, refuseOtherSite } from "../../../tools"

/** Writes down how a run ended. The first report stands. */
export async function POST(
  request: Request,
  context: RouteContext<"/api/backtest/runs/[run]/result">
): Promise<Response> {
  const viewer = await requireUser()
  if (viewer instanceof Response) return viewer
  const otherSite = refuseOtherSite(request)
  if (otherSite) return otherSite
  const [{ run }, body] = await Promise.all([context.params, bodyOf(request)])
  return answer(request, (tools) => finishRun(tools, run, body))
}
