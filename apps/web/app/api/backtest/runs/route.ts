import { startRun } from "../../../../lib/backtest/server/service"

import { answer, bodyOf } from "../tools"

/** Counts a run and answers with what it may load. The lock is decided here. */
export async function POST(request: Request): Promise<Response> {
  const body = await bodyOf(request)
  return answer((tools) => startRun(tools, body))
}
