/** The way to Stella's server (`apps/stella`), for whoever reads or changes coding sessions. */
import { type CodingServer, connectCoding } from "@ktrader/agent/sessions"
import { StellaError } from "@ktrader/agent/stella"
import { isSuperUser } from "@ktrader/db/tenant"

import { missingForAgent } from "../agent/settings"
import type { Answer } from "../http"
import { type Context, no, yes } from "./handler"

/** Stella's server of this deployment. Null when none is set. */
export function codingServer(
  env: Readonly<Record<string, string | undefined>>
): CodingServer | null {
  if (missingForAgent(env).length > 0) return null
  return connectCoding({
    url: env.STELLA_URL?.trim() ?? "",
    token: env.STELLA_TOKEN?.trim() ?? "",
  })
}

/** Asks the server. What it refuses goes to the caller in its own words. */
export async function askCoding<T>(
  { tools, viewer }: Context,
  work: (server: CodingServer) => Promise<T>
): Promise<Answer<T>> {
  // They work on ktrader itself. A tenant has none, whatever id it asks for.
  if (!isSuperUser(viewer))
    return no(404, "no_coding", "This account has no coding sessions.")
  if (tools.coding === null)
    return no(
      503,
      "no_coding",
      `There is no server for coding sessions here. Set ${missingForAgent(tools.env).join(" and ")}, then deploy again.`
    )
  try {
    return yes(await work(tools.coding))
  } catch (error) {
    if (!(error instanceof StellaError)) throw error
    const { status, message } = error
    // Its 401 means that the password here is wrong, not that the caller has to sign in.
    return no(
      status === 400 || status === 404 || status === 409 ? status : 502,
      "coding",
      message
    )
  }
}
