import type { Needs } from "@ktrader/capabilities/capability"
import { can } from "@ktrader/db/viewer"
import type { Feature, Viewer } from "@ktrader/db/viewer"

/** What an account has to include. `signed_in` is for what everybody with an account may do. */
export type Access = Feature | "signed_in"

/** The one question about what somebody may use, for a route, a page and a capability alike. */
export const mayUse = (viewer: Viewer, needs: Access | Needs): boolean =>
  needs === "signed_in" || can(viewer, needs)
