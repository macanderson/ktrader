/**
 * The servers the browser tests run against. All four serve the same build.
 * They differ only in what they were started with, which is what the owner
 * lock goes by.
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

export const addressOf = (port: number): string => `http://localhost:${port}`
