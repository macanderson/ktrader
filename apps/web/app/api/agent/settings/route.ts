import { getDocuments } from "@ktrader/db"
import type { Viewer } from "@ktrader/db"

import { isAgentSettingsAsked } from "../../../../lib/agent/provider"
import { senderOf } from "../../../../lib/owner/sender"
import {
  orderCredentials,
  removeCredential,
  saveCredential,
} from "../../../../server/agent/credentials"
import {
  type ProviderTools,
  showAgent,
  testCredential,
} from "../../../../server/agent/provider"
import { no, yes } from "../../../../server/capabilities/handler"
import { route } from "../../../../server/http"
import { sharedLimiter } from "../../../../server/limits"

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

/** The keys of the agent in their order, and what goes with each. Never a key itself. */
export const GET = route({ feature: "signed_in" }, async ({ viewer }) =>
  yes(await showAgent(toolsFor(viewer)))
)

/**
 * Adds, changes, orders, removes or tests a key. One is taken on ktrader's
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
    if (body.kind === "test") return testCredential(tools, body.id)
    const done =
      body.kind === "save"
        ? await saveCredential(tools, body)
        : body.kind === "remove"
          ? await removeCredential(tools, body.id)
          : await orderCredentials(tools, body.ids)
    return done.ok ? yes(await showAgent(tools)) : done
  }
)
