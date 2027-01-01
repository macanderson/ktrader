import { openApi } from "@ktrader/capabilities/openapi"

import { listFor } from "../../../../server/capabilities/may-call"
import { route } from "../../../../server/http"

/** The same list as an OpenAPI document, for a program that builds its client from one. */
export const GET = route(
  { feature: "signed_in", programs: "http" },
  ({ viewer }) => ({
    ok: true,
    value: openApi(listFor({ viewer, via: "http" })),
  })
)
