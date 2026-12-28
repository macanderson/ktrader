import { requireOwner } from "../../../owner"

import { commit } from "../../../../lib/backtest/server/service"

import { answer, bodyOf } from "../tools"

/** Saves a rule and calls it final. Only such a rule gets a look at the locked weeks. */
export async function POST(request: Request): Promise<Response> {
  const stranger = await requireOwner()
  if (stranger) return stranger
  const body = await bodyOf(request)
  return answer((tools) => commit(tools, body))
}
