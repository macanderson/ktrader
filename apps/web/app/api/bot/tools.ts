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

import { isBotId } from "@ktrader/core/bots/list"
import { ownerOfBot, readBotList } from "@ktrader/db"
import type { Viewer } from "@ktrader/db"
import { cookies } from "next/headers"

import { askedBot, type BotSide } from "../../bot/side"
import { SAMPLE_COOKIE, samplesAllowed } from "../../journal/sources"
import { requireUserPage } from "../../owner"

import { storageOf } from "../../../server/storage"
import { NO_SUCH_BOT } from "../../bot/words"
import type { Answer, BotTools } from "./service"

const NOT_ON_LIST: Answer<never> = {
  ok: false,
  status: 404,
  refusal: {
    reason: "no_such_bot",
    error: NO_SUCH_BOT,
  },
}

/** The names of the bot's stand-ins all begin like this. Other names belong to other pages' tests. */
const SAMPLE_PREFIX = "bot-"

/**
 * The commit that production serves. It comes from main, so the bot's server
 * accepts it. A preview runs a branch, which that server refuses. Our own server's
 * image says its commit in `KTRADER_COMMIT` (`deploy/Dockerfile`).
 */
export const deployedCommit = (
  env: Readonly<Record<string, string | undefined>> = process.env
): string | null => {
  const isOnVercel = Boolean(env.VERCEL || env.VERCEL_ENV)
  if (isOnVercel && env.VERCEL_ENV !== "production") return null
  const commit = isOnVercel ? env.VERCEL_GIT_COMMIT_SHA : env.KTRADER_COMMIT
  return commit && /^[0-9a-f]{40}$/.test(commit) ? commit : null
}

/**
 * The storage for the request at hand, and which of the two bots from before the list it
 * is about. A route passes on whom it let in. A page passes nobody, and then it is whoever is
 * signed in: anybody else is sent to the sign-in page. Call `await connection()` first in a
 * page. Only `openTools` of the capabilities makes an agent of who asks.
 */
export async function botTools(
  side: BotSide,
  knownViewer?: Viewer
): Promise<BotTools> {
  const who = knownViewer ?? (await requireUserPage())
  const sample = samplesAllowed()
    ? ((await cookies()).get(SAMPLE_COOKIE)?.value ?? null)
    : null
  if (sample?.startsWith(SAMPLE_PREFIX)) {
    // Loaded here and nowhere else, so that an ordinary server never runs any of it.
    const { sampleBotTools } = await import("../../../e2e/bot-samples")
    return sampleBotTools(sample, side)
  }
  const { store, openDb } = storageOf(who)
  return {
    sample: null,
    viewer: { ...who, side },
    caller: "person",
    store,
    openDb,
    commit: deployedCommit(),
    now: () => Date.now(),
    newId: randomUUID,
  }
}

/** `tools` for any bot of the list, by its id. */
export async function onList(
  id: string,
  tools: (side: BotSide) => Promise<BotTools>
): Promise<Answer<BotTools>> {
  if (id === "real" || id === "paper")
    return { ok: true, value: await tools(id) }
  if (!isBotId(id)) return NOT_ON_LIST
  const one = await tools("paper")
  const list = await readBotList(one.store, one.viewer)
  const bot = list?.bots.find((listed) => listed.id === id)
  if (!bot) return NOT_ON_LIST
  const viewer = ownerOfBot(one.viewer, bot)
  const isAway = bot.archivedTs !== null
  return { ok: true, value: { ...one, viewer, name: bot.name, isAway } }
}

/** What a route does with the bot that the request names. */
export async function onAskedBot<T>(
  query: URLSearchParams,
  viewer: Viewer,
  work: (tools: BotTools) => Promise<Answer<T>>
): Promise<Answer<T>> {
  const tools = await onList(askedBot(query), (side) => botTools(side, viewer))
  return tools.ok ? work(tools.value) : tools
}
