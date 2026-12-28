import { can } from "@ktrader/db"
import { connection } from "next/server"

import { requestSources } from "../../journal/sources"
import { requireOwner } from "../../owner"

import { readPlaybookAnswer } from "./playbook"

const HEADERS = { "Cache-Control": "no-store" }

/** Which rule is on duty, since when, and how each rule did on paper. One read from file storage. */
export async function GET(): Promise<Response> {
  await connection()
  const stranger = await requireOwner()
  if (stranger) return stranger
  try {
    const sources = await requestSources()
    if (!can(sources.viewer, "practice_bot"))
      return new Response(null, { status: 403 })
    return Response.json(await readPlaybookAnswer(sources), {
      headers: HEADERS,
    })
  } catch {
    // What a library says about a failed read is not ours to word, and may name a secret.
    return Response.json(
      {
        error:
          "The playbook's record could not be read from file storage. It is tried again in a minute.",
      },
      { status: 503, headers: HEADERS }
    )
  }
}
