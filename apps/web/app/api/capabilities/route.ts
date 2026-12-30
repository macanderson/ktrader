import { listAll } from "@ktrader/capabilities/registry"

import { route } from "../../../server/http"

/** Everything that can be asked of ktrader, with the shape of each input. The CLI builds its commands from this. */
export const GET = route({ feature: "signed_in", programs: true }, () => ({
  ok: true,
  value: { capabilities: listAll() },
}))
