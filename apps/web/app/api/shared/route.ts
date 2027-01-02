import { route } from "../../../server/http"
import { readShared } from "../../../server/sharing/member"
import { storageOf } from "../../../server/storage"

/** What is shared with whoever asks, and how their bot does. */
export const GET = route({ feature: "shared_strategies" }, ({ viewer }) =>
  readShared({
    viewer,
    store: storageOf(viewer).store,
    now: () => Date.now(),
  })
)
