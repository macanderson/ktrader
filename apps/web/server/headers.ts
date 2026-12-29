/**
 * The headers that every answer carries, pages and data alike. `next.config.ts`
 * sends them, and nothing else sets any of the four.
 */

/** The address that takes a browser's reports about the policy. */
export const REPORT_PATH = "/api/session/csp"

/**
 * What a page may load and talk to. Report-only for now: a browser says what
 * it would have blocked, and blocks nothing.
 */
const CONTENT_POLICY: Readonly<Record<string, readonly string[]>> = {
  "default-src": ["'self'"],
  "script-src": [
    "'self'",
    // Pages are kept as built, so Next's inline scripts cannot carry a fresh nonce.
    "'unsafe-inline'",
    // zod tries once whether it may build code, and `next dev` needs it.
    "'unsafe-eval'",
  ],
  "style-src": ["'self'", "'unsafe-inline'"],
  "img-src": ["'self'", "data:", "blob:"],
  "font-src": ["'self'"],
  // The prices in the browser come straight from the two exchanges.
  "connect-src": ["'self'", "wss://ws.kraken.com", "wss://ws.bitstamp.net"],
  "worker-src": ["'self'", "blob:"],
  "manifest-src": ["'self'"],
  "object-src": ["'none'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'"],
  "frame-ancestors": ["'none'"],
  // Without an address for reports a browser ignores a policy that only reports.
  "report-uri": [REPORT_PATH],
}

const TWO_YEARS = 2 * 365 * 24 * 60 * 60

export const SECURITY_HEADERS: readonly { key: string; value: string }[] = [
  {
    key: "Content-Security-Policy-Report-Only",
    value: Object.entries(CONTENT_POLICY)
      .map(([name, sources]) => [name, ...sources].join(" "))
      .join("; "),
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Another site is never told which page somebody came from.
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Strict-Transport-Security", value: `max-age=${TWO_YEARS}` },
]
