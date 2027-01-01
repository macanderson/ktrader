import { randomUUID } from "node:crypto"

import { getDocuments } from "@ktrader/db"
import type { Viewer } from "@ktrader/db"

import { isAgentSettingsAsked } from "../../../../lib/agent/provider"
import { senderOf } from "../../../../lib/owner/sender"
import {
  type ProviderTools,
  saveProvider,
  showAgent,
  testAgent,
} from "../../../../server/agent/provider"
import { no, yes } from "../../../../server/capabilities/handler"
import { route } from "../../../../server/http"
import { sharedLimiter } from "../../../../server/limits"
import { recorded } from "../../../../server/record/account"

export const maxDuration = 60

const often = sharedLimiter({
  name: "agent-settings",
  most: 20,
  withinMs: 60_000,
  now: () => Date.now(),
  store: getDocuments,
})

const toolsFor = (viewer: Viewer): ProviderTools => ({
  viewer,
  store: getDocuments(),
  env: process.env,
  now: () => Date.now(),
})

/** Which model answers for the agent, and which others there are. Never a key. */
export const GET = route({ feature: "signed_in" }, async ({ viewer }) =>
  yes(await showAgent(toolsFor(viewer)))
)

/**
 * Saves a provider with its key, or tests the one that is saved. A key is taken on ktrader's
 * own page alone: it must not pass through the log of changes that every capability writes.
 */
export const POST = route(
  {
    feature: "signed_in",
    changes: true,
    body: isAgentSettingsAsked,
    limit: { by: often },
  },
  async ({ request, viewer, body }) => {
    if (senderOf(request.headers) !== "this_site")
      return no(403, "not_a_page", "A key is entered on ktrader's own page.")
    const tools = toolsFor(viewer)
    if (body.kind === "test") return testAgent(tools)
    // The key is no part of what is written down, only whether one was sent.
    const { id, model, effort, key } = body
    const saved = await recorded(
      { ...tools, newId: randomUUID },
      "page",
      "agent_settings_save",
      {
        id,
        model,
        effort,
        key: key === undefined ? "kept" : key === null ? "taken away" : "new",
      },
      () => saveProvider(tools, body)
    )
    return saved.ok ? yes(await showAgent(tools)) : saved
  }
)
