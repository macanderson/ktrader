import { connection } from "next/server"

import { requireOwner } from "../../../owner"

import { readHistory } from "../service"
import { answer } from "../tools"

/**
 * Every order with its reason, the newest lines of the signal log, and the
 * commands so far. With `check=1` the whole signal log is read and its chain
 * is proven, which takes longer the longer the log is.
 */
export async function GET(request: Request): Promise<Response> {
  await connection()
  const stranger = await requireOwner()
  if (stranger) return stranger
  const asked = new URL(request.url).searchParams
  return answer((tools) =>
    readHistory(tools, {
      check: asked.get("check") === "1",
      run: asked.get("run"),
      before: asked.get("before"),
    })
  )
}
