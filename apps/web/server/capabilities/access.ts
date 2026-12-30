import type { Needs } from "@ktrader/capabilities/capability"
import { can } from "@ktrader/db/viewer"
import type { Viewer } from "@ktrader/db/viewer"

/** The same question that `viewerWith` in `app/owner.ts` asks for a route. */
export const mayUse = (viewer: Viewer, needs: Needs): boolean =>
  needs === "signed_in" || can(viewer, needs)
