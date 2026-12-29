/**
 * The lock of the server this code runs in. The one place that reads the
 * settings for it. Server only: the key never leaves this side. The first import
 * makes the build fail when something for the browser loads this file.
 */
import "server-only"

import { ACCESS_KEY_NAME, lockOf } from "./lock"
import type { Lock } from "./lock"

/**
 * How and where this process runs: whether it is a production build, whether
 * Vercel has left a sign, and whether the lock was taken off for a build on
 * somebody's own machine. That is settled when the process starts and cannot
 * change while it runs, so it is looked at once, here.
 */
const IS_PRODUCTION_BUILD = process.env.NODE_ENV === "production"
const AT_START = {
  VERCEL: process.env.VERCEL,
  VERCEL_ENV: process.env.VERCEL_ENV,
  VERCEL_URL: process.env.VERCEL_URL,
  VERCEL_REGION: process.env.VERCEL_REGION,
  VERCEL_DEPLOYMENT_ID: process.env.VERCEL_DEPLOYMENT_ID,
  OWNER_LOCK: process.env.OWNER_LOCK,
}

/** How this server is locked right now. The key is read anew every time and never kept. */
export const deploymentLock = (): Lock =>
  lockOf(
    { ...AT_START, [ACCESS_KEY_NAME]: process.env.OWNER_ACCESS_KEY },
    IS_PRODUCTION_BUILD
  )
