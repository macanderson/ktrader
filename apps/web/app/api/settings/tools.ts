/** What the settings' address works with, and how its answers go out. */
import { getDb, getViewer } from "@ktrader/db"

import { senderOf } from "../../../lib/owner/sender"
import type { SettingsRefusal } from "../../../lib/settings/api"

import { requireOwnerPage } from "../../owner"

import type { Answer, SettingsTools } from "./service"

const HEADERS = { "Cache-Control": "no-store" }

const NO_ANSWER: SettingsRefusal = {
  reason: "unreachable",
  error: "The database did not answer. Try again in a moment.",
}

const OTHER_SITE: SettingsRefusal = {
  reason: "other_site",
  error: "Settings can only be changed on ktrader's own pages.",
}

async function settingsTools(): Promise<SettingsTools> {
  await requireOwnerPage()
  return {
    viewer: await getViewer(),
    openDb: getDb,
    now: () => Date.now(),
  }
}

/** What the page sent, or null when that is not JSON. */
export async function bodyOf(request: Request): Promise<unknown> {
  try {
    return (await request.json()) as unknown
  } catch {
    return null
  }
}

const refuse = (status: number, refusal: SettingsRefusal): Response =>
  Response.json(refusal, { status, headers: HEADERS })

/** Storage that breaks is an answer too. What it said stays here, because it can name what is secret. */
export async function answer(
  ask: (tools: SettingsTools) => Promise<Answer>
): Promise<Response> {
  try {
    const found = await ask(await settingsTools())
    return found.ok
      ? Response.json(found.value, { headers: HEADERS })
      : refuse(found.status, found.refusal)
  } catch {
    return refuse(503, NO_ANSWER)
  }
}

/** The same for a change, which a page of another site may not make: see `lib/owner/sender.ts`. */
export const answerChange = (
  request: Request,
  ask: (tools: SettingsTools) => Promise<Answer>
): Promise<Response> =>
  senderOf(request.headers) === "other_site"
    ? Promise.resolve(refuse(403, OTHER_SITE))
    : answer(ask)
