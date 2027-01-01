import { openApi } from "@ktrader/capabilities/openapi"

import { logHttpStop } from "../../../../server/capabilities/door"
import { listFor } from "../../../../server/capabilities/may-call"
import { listsOften } from "../../../../server/capabilities/often"
import { route } from "../../../../server/http"

/** The same list as an OpenAPI document, for a program that builds its client from one. */
export const GET = route(
  {
    feature: "signed_in",
    programs: "http",
    limit: { by: listsOften },
    onStop: logHttpStop,
  },
  ({ viewer }) => ({
    ok: true,
    value: openApi(listFor({ viewer, via: "http" })),
  })
)
