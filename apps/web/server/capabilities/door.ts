/**
 * What the doors for programs share: who came in by HTTP, and the line in the server's log
 * about a request that was stopped before `invoke`, which writes the line of every other one.
 */
import type { WayIn } from "@ktrader/capabilities/approval"
import { isCapabilityName } from "@ktrader/capabilities/registry"
import type { Viewer } from "@ktrader/db"

import { accountOf, type Stopped } from "../http"
import { logCall } from "../log"

/** The CLI says who it is. Every other program is `http`. */
export const httpVia = (request: Request): "cli" | "http" =>
  request.headers.get("x-ktrader-client") === "cli" ? "cli" : "http"

/** @param name What was asked for. It is only written down when there is such a capability. */
export const logStopped = (
  name: unknown,
  { viewer, via }: { viewer: Viewer; via: WayIn },
  outcome: string
): void =>
  logCall({
    capability:
      typeof name === "string" && isCapabilityName(name) ? name : null,
    via,
    account: accountOf(viewer),
    outcome,
  })

/** `onStop` of the routes below /api/capabilities. The lists have no name in their address. */
export const logHttpStop = ({
  reason,
  request,
  viewer,
  params,
}: Stopped): void =>
  logStopped(params.name, { viewer, via: httpVia(request) }, reason)
