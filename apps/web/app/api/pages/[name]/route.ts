import { route } from "../../../../server/http"
import { pack, unpack } from "../../../../server/pages/plain"
import {
  ASKED,
  isReadingName,
  type ReadingName,
  READINGS,
} from "../../../../server/pages/readings"

export const maxDuration = 60

const bad = {
  ok: false,
  status: 400,
  refusal: {
    reason: "bad_request",
    error: "The server could not read what this page asks for.",
  },
} as const

const unpacked = (text: string | null): unknown => {
  try {
    return unpack(text ?? "")
  } catch {
    return undefined
  }
}

async function told(name: ReadingName, asked: unknown): Promise<unknown> {
  const { isAsked, read } = READINGS[name] as {
    isAsked(value: unknown): boolean
    read(asked: unknown): Promise<unknown>
  }
  return isAsked(asked) ? { told: await read(asked) } : null
}

/**
 * What a page of the frontend reads on the server: `server/pages/ask.ts` asks this at
 * the backend, with the cookie of whoever opened the page. Each reading asks for the
 * feature it needs itself, and answers null without it.
 */
export const GET = route(
  { feature: "signed_in" },
  async ({ params, query }) => {
    const { name = "" } = params
    if (!isReadingName(name)) return { ...bad, status: 404 }
    const answer = await told(name, unpacked(query.get(ASKED)))
    return answer === null
      ? bad
      : new Response(pack(answer), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          },
        })
  }
)
