/**
 * The lock of the deployment this code runs in. The one place that reads the
 * settings for it. Server only: the key never leaves this side.
 */
import { lockOf } from "./lock"
import type { Lock } from "./lock"

/**
 * Whether this process runs on Vercel. That is settled when it starts and
 * cannot change while it runs, so it is looked at once, here.
 */
const ON_VERCEL = Boolean(process.env.VERCEL)

/** How this deployment is locked right now. The key is read anew every time and never kept. */
export const deploymentLock = (): Lock => lockOf(process.env, ON_VERCEL)
