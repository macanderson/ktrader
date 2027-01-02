/**
 * The servers the browser tests run against. The first four serve the same build.
 * They differ only in what they were started with, which is what the owner
 * lock goes by. The last two serve a frontend, which is a build of its own.
 */

/** A made-up access key for the test server that is locked. It opens nothing anywhere else. */
export const MADE_UP_KEY = "made-up-access-key-for-the-browser-tests-0123456789"

/** The ordinary server: no key, and started with `OWNER_LOCK=off`, so it is open as `pnpm dev` is. */
export const PORT = Number(process.env.E2E_PORT ?? 3210)
/** Started with the made-up key: everything needs a session. */
export const LOCKED_PORT = Number(process.env.E2E_LOCKED_PORT ?? PORT + 1)
/** Started as on Vercel and without a key: locked, and nobody can sign in. */
export const NO_KEY_PORT = Number(process.env.E2E_NO_KEY_PORT ?? PORT + 2)

/** Started with nothing at all: a production build without a key, so it is locked for everybody. */
export const BARE_PORT = Number(process.env.E2E_BARE_PORT ?? PORT + 3)

/** A frontend (`BACKEND_URL`) with nothing but the made-up key. The locked server is its backend. */
export const FRONTEND_PORT = Number(process.env.E2E_FRONTEND_PORT ?? PORT + 4)
/** The same frontend, whose pages ask a backend that is not there. */
export const ALONE_PORT = Number(process.env.E2E_ALONE_PORT ?? PORT + 5)
/** Nothing listens at this port. */
export const NOBODY = `http://localhost:${ALONE_PORT + 1}`

/** Where the frontend's build goes. The ordinary build empties ".next", so it comes first. */
export const FRONTEND_DIR = ".next/frontend"

/** A made-up token for programs. Only the backend knows it. */
export const MADE_UP_TOKEN = "made-up-program-token-for-the-browser-tests-0123"

/**
 * What a test server may take over from the shell. Not one of these opens a store or an account.
 * The build fetches its fonts, and behind a proxy only through the names in the second line.
 */
const HARMLESS = new RegExp(
  "^(PATH|HOME|USER|SHELL|LANG|LC_.*|TERM|TMPDIR|TEMP|TMP|CI|NODE_ENV|NEXT_TELEMETRY_DISABLED|PLAYWRIGHT_.*|E2E_.*" +
    "|HTTPS?_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|NEXT_TURBOPACK_EXPERIMENTAL_USE_SYSTEM_TLS_CERTS)$",
  "i"
)

/**
 * Everything else the shell has set, emptied. Playwright gives a server the whole
 * environment of the shell, and one with the live keys in it would read the real
 * storage and ask Kalshi with the owner's key.
 */
export const withoutTheShell = (
  shell: Readonly<Record<string, string | undefined>>
): Record<string, string> =>
  Object.fromEntries(
    Object.keys(shell)
      .filter((name) => !HARMLESS.test(name))
      .map((name) => [name, ""])
  )

/** Whatever the shell has set, a server only shows a sign of Vercel when it is started with one. */
export const NOT_ON_VERCEL = {
  VERCEL: "",
  VERCEL_ENV: "",
  VERCEL_URL: "",
  VERCEL_REGION: "",
  VERCEL_DEPLOYMENT_ID: "",
}

/**
 * What a test server without a lock is started with. A production build
 * without a key is locked for everybody. A server of the tests runs on the
 * machine of whoever tests, and says so.
 */
export const NO_LOCK = {
  OWNER_LOCK: "off",
  OWNER_ACCESS_KEY: "",
  ...NOT_ON_VERCEL,
}

/**
 * What the first server has, and with it the build that the first four serve. CI builds the app
 * in a step of its own with the same settings: .github/checks/ci-parts.test.mjs compares them.
 */
export const FIRST = {
  // Blocks what the content policy does not list (`server/headers.ts`).
  CONTENT_POLICY: "block",
  // Lets a test ask for made-up records by name: see `app/journal/sources.ts`.
  KTRADER_SAMPLE_RECORDS: "1",
  // No key, and the lock taken off: the tests of the pages need no sign-in.
  ...NO_LOCK,
}

export const addressOf = (port: number): string => `http://localhost:${port}`
