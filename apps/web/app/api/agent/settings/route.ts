import { randomUUID } from "node:crypto"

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
import { writtenDown } from "../../../../server/agent/written-down"
import { no, yes } from "../../../../server/capabilities/handler"
import { type Answer, route } from "../../../../server/http"
import { sharedLimiter } from "../../../../server/limits"
import { recorded } from "../../../../server/record/account"
import { storageOf, systemDocuments } from "../../../../server/storage"

export const maxDuration = 60

const often = sharedLimiter({
  name: "agent-settings",
  most: 20,
  withinMs: 60_000,
  now: () => Date.now(),
  store: systemDocuments,
})

const toolsFor = (viewer: Viewer): ProviderTools => ({
  viewer,
  store: storageOf(viewer).store,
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
    const done = await recorded(
      { ...tools, newId: randomUUID },
      "page",
      "agent_settings_save",
      await writtenDown(tools, body),
      (): Promise<Answer<unknown>> =>
        body.kind === "save"
          ? saveCredential(tools, body)
          : body.kind === "remove"
            ? removeCredential(tools, body.id)
            : orderCredentials(tools, body.ids)
    )
    return done.ok ? yes(await showAgent(tools)) : done
  }
)
