import { isObject, route } from "../../../../server/http"
import { memoryLimiter } from "../../../../server/limits"

const REPORTS_A_MINUTE = 20
const LONGEST = 200

const often = memoryLimiter({
  most: REPORTS_A_MINUTE,
  withinMs: 60_000,
  now: () => Date.now(),
})

/** One word of a report, short and on one line. What a browser sends is not to be trusted. */
const word = (value: unknown): string =>
  typeof value === "string"
    ? value.replace(/[^\x21-\x7e]/g, " ").slice(0, LONGEST)
    : "unknown"

/** Where something was loaded from, without the part that can hold personal data. */
const placeOf = (address: unknown): string =>
  word(address).split(/[?#]/)[0] ?? ""

/**
 * Where a browser says that a page did something the content policy does not
 * list (`server/headers.ts`). It becomes one line in the server's log, so that
 * the list can be put right before the policy starts to block.
 */
export const POST = route(
  {
    feature: "signed_in",
    changes: true,
    body: isObject,
    limit: { by: often },
  },
  ({ body }) => {
    const report = body["csp-report"]
    if (isObject(report))
      console.warn(
        `content policy: ${word(report["effective-directive"] ?? report["violated-directive"])} does not list ${placeOf(report["blocked-uri"])} on ${placeOf(report["document-uri"])}`
      )
    return new Response(null, { status: 204 })
  }
)
