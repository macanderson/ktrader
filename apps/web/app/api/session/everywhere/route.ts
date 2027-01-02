import { route } from "../../../../server/http"
import { endSessionsOf } from "../../../../server/users/service"

import { goodbye } from "../session"

/** Signs whoever asks out on every device, this one too. */
export const POST = route(
  { feature: "signed_in", changes: true },
  async ({ request, viewer }) => {
    await endSessionsOf(viewer)
    return goodbye(
      request,
      Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } })
    )
  }
)
