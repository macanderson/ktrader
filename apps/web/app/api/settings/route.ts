import { randomUUID } from "node:crypto"

import { getDb, getDocuments } from "@ktrader/db"
import type { Viewer } from "@ktrader/db"

import { isObject, route } from "../../../server/http"
import { recorded } from "../../../server/record/account"

import { readAccount, saveAccount } from "./service"
import type { SettingsTools } from "./service"

const toolsFor = (viewer: Viewer): SettingsTools => ({
  viewer,
  store: getDocuments(),
  openDb: getDb,
  now: () => Date.now(),
})

/**
 * The settings that the account holds, and which of all settings its plan
 * leaves out. Everybody has settings, so no feature is needed for the address:
 * the service asks for each setting on its own.
 */
export const GET = route({ feature: "signed_in" }, ({ viewer }) =>
  readAccount(toolsFor(viewer))
)

/** Saves one or more of them. */
export const POST = route(
  { feature: "signed_in", changes: true, body: isObject },
  ({ viewer, body }) => {
    const tools = toolsFor(viewer)
    return recorded(
      { ...tools, newId: randomUUID },
      "page",
      "settings_save",
      { values: body.values },
      () => saveAccount(tools, body)
    )
  }
)
