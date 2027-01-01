import { listFor } from "../../../server/capabilities/may-call"
import { route } from "../../../server/http"

/** Everything that the caller may ask of ktrader, with the shape of each input. The CLI builds its commands from this. */
export const GET = route(
  { feature: "signed_in", programs: "http" },
  ({ viewer }) => ({
    ok: true,
    value: { capabilities: listFor({ viewer, via: "http" }) },
  })
)
