/**
 * What the Bot page and its routes have in common: the storage of this
 * deployment and who is asking. The decisions are in `service.ts`, and how a
 * route checks a request and answers it is in `server/http.ts`.
 *
 * A browser test can ask for made-up documents by name in a cookie, the way
 * the Journal's tests do. They are only ever read on a server that was started
 * with `KTRADER_SAMPLE_RECORDS=1`, never on Vercel.
 */
import { randomUUID } from "node:crypto"

import { getDb, getDocuments, getViewer } from "@ktrader/db"
import type { Viewer } from "@ktrader/db"
import { cookies } from "next/headers"

import type { BotSide } from "../../bot/side"
import { SAMPLE_COOKIE, samplesAllowed } from "../../journal/sources"
import { requireOwnerPage } from "../../owner"

import type { BotTools } from "./service"

/** The names of the bot's stand-ins all begin like this. Other names belong to other pages' tests. */
const SAMPLE_PREFIX = "bot-"

/**
 * The commit that production serves. It comes from main, so the bot's server
 * accepts it. A preview runs a branch, which that server refuses.
 */
export const deployedCommit = (
  env: Readonly<Record<string, string | undefined>> = process.env
): string | null => {
  const commit = env.VERCEL_GIT_COMMIT_SHA ?? ""
  return env.VERCEL_ENV === "production" && /^[0-9a-f]{40}$/.test(commit)
    ? commit
    : null
}

/**
 * The storage for the request at hand, and the bot it is about. A route passes
 * on whom it let in. A page passes nobody, and then only the owner gets it: anybody else is sent to the
 * sign-in page. Call `await connection()` first in a page.
 */
export async function botTools(
  side: BotSide,
  knownViewer?: Viewer
): Promise<BotTools> {
  if (!knownViewer) await requireOwnerPage()
  const sample = samplesAllowed()
    ? ((await cookies()).get(SAMPLE_COOKIE)?.value ?? null)
    : null
  if (sample?.startsWith(SAMPLE_PREFIX)) {
    // Loaded here and nowhere else, so that an ordinary server never runs any of it.
    const { sampleBotTools } = await import("../../../e2e/bot-samples")
    return sampleBotTools(sample, side)
  }
  return {
    sample: null,
    viewer: { ...(knownViewer ?? (await getViewer())), side },
    store: getDocuments(),
    openDb: getDb,
    commit: deployedCommit(),
    now: () => Date.now(),
    newId: randomUUID,
  }
}
