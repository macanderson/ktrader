import { finishRun } from "../../../../../../lib/backtest/server/service"

import { answer, bodyOf } from "../../../tools"

/** Writes down how a run ended. The first report stands. */
export async function POST(
  request: Request,
  context: RouteContext<"/api/backtest/runs/[run]/result">
): Promise<Response> {
  const [{ run }, body] = await Promise.all([context.params, bodyOf(request)])
  return answer((tools) => finishRun(tools, run, body))
}
