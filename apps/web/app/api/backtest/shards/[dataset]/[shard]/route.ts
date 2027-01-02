import { connection } from "next/server"

import { requireUser } from "../../../../../owner"

import { readDay } from "../../../../../../lib/backtest/server/service"

import { answer } from "../../../tools"

/** A day never changes, so a browser may keep an open one for good. It is still nobody else's. */
const KEEP = "private, max-age=31536000, immutable"

/** One day of markets, packed. A locked day only goes to the locked run that is under way. */
export async function GET(
  request: Request,
  context: RouteContext<"/api/backtest/shards/[dataset]/[shard]">
): Promise<Response> {
  await connection()
  const viewer = await requireUser()
  if (viewer instanceof Response) return viewer
  const { dataset, shard } = await context.params
  const run = new URL(request.url).searchParams.get("run")
  return answer(
    request,
    (tools) => readDay(tools, dataset, shard, run),
    ({ body, locked }) =>
      new Response(new Uint8Array(body), {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(body.length),
          "Cache-Control": locked ? "no-store" : KEEP,
        },
      })
  )
}
