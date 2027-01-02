import { can } from "@ktrader/db"
import { connection } from "next/server"

import type { Refusal } from "@/lib/backtest/api"
import { readSetup } from "../../../lib/backtest/server/service"

import { requireUser } from "../../owner"

import { answer } from "./tools"

const NOT_ALLOWED: Refusal = {
  reason: "not_allowed",
  error: "This account may not run backtests.",
}

/** What there is to test on, the saved rules and the runs so far. */
export async function GET(request: Request): Promise<Response> {
  await connection()
  const viewer = await requireUser()
  if (viewer instanceof Response) return viewer
  return answer(request, async (tools) =>
    can(tools.viewer, "backtest")
      ? { ok: true, value: await readSetup(tools) }
      : { ok: false, status: 403, refusal: NOT_ALLOWED }
  )
}
