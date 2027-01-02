import { requireUser } from "../../../owner"

import { commit } from "../../../../lib/backtest/server/service"

import { recorded } from "../../../../server/record/account"

import { answer, bodyOf, refuseOtherSite } from "../tools"

/** Saves a rule and calls it final. Only such a rule gets a look at the locked weeks. */
export async function POST(request: Request): Promise<Response> {
  const viewer = await requireUser()
  if (viewer instanceof Response) return viewer
  const otherSite = refuseOtherSite(request)
  if (otherSite) return otherSite
  const body = await bodyOf(request)
  return answer(request, (tools) =>
    recorded(tools, "page", "rule_commit", body, () => commit(tools, body))
  )
}
