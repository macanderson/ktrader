/**
 * The headers that every answer carries, pages and data alike. `next.config.ts`
 * sends them. Nothing else sets any of the four, but for the picture of a report, which adds a
 * stricter policy of its own (`reportPicture` in `artifacts/answers.ts`).
 */

/** The address that takes a browser's reports about the policy. */
export const REPORT_PATH = "/api/session/csp"

/**
 * `CONTENT_POLICY`: what a browser does with what the policy below does not list. Not set or
 * `report`, it says so and lets it happen. `block`, it says so and stops it. It counts when the
 * app is built, as everything in `next.config.ts` does.
 */
const POLICY_NAME = "CONTENT_POLICY"

const BLOCKS = "Content-Security-Policy"

function policyHeader(said: string): string {
  if (said === "block") return BLOCKS
  if (said === "" || said === "report")
    return "Content-Security-Policy-Report-Only"
  throw new Error(
    `${POLICY_NAME} is neither "report" nor "block". Set it to one of them, or remove it, then build again.`
  )
}

/** What a page and its workers may load and talk to. */
const CONTENT_POLICY: Readonly<Record<string, readonly string[]>> = {
  "default-src": ["'self'"],
  "script-src": [
    "'self'",
    // Pages are kept as built, so Next's inline scripts cannot carry a fresh nonce.
    "'unsafe-inline'",
    // `next dev` builds code out of text. Nothing in a production build may: `lib/no-eval.ts`.
    ...(process.env.NODE_ENV === "development" ? ["'unsafe-eval'"] : []),
  ],
  "style-src": ["'self'", "'unsafe-inline'"],
  "img-src": ["'self'", "data:", "blob:"],
  // The font of a report is part of its page: `@ktrader/reports/frame`. Its frame inherits this policy.
  "font-src": ["'self'", "data:"],
  // The prices in the browser come straight from the two exchanges.
  "connect-src": ["'self'", "wss://ws.kraken.com", "wss://ws.bitstamp.net"],
  "worker-src": ["'self'", "blob:"],
  "manifest-src": ["'self'"],
  "object-src": ["'none'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'"],
  "frame-ancestors": ["'none'"],
  // Needed when it blocks too: a mistake in the list shows nowhere else.
  "report-uri": [REPORT_PATH],
}

const HEADER = policyHeader(process.env[POLICY_NAME]?.trim() ?? "")

const TWO_YEARS = 2 * 365 * 24 * 60 * 60

export const SECURITY_HEADERS: readonly { key: string; value: string }[] = [
  {
    key: HEADER,
    value: Object.entries(CONTENT_POLICY)
      .map(([name, sources]) => [name, ...sources].join(" "))
      .join("; "),
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Another site is never told which page somebody came from.
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Strict-Transport-Security", value: `max-age=${TWO_YEARS}` },
]

/**
 * For pages, and it always stops: a frame of this site never goes to another one. The sandbox and
 * the policy of a report (`@ktrader/reports/frame`) do not hold its frame back from that, and an
 * address can carry what stands in the report. `CONTENT_POLICY` holds it back once it blocks.
 */
export const FRAME_HEADERS: typeof SECURITY_HEADERS =
  HEADER === BLOCKS ? [] : [{ key: BLOCKS, value: "frame-src 'self'" }]
