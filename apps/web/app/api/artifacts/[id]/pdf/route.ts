import { reportPdf } from "../../../../../server/artifacts/answers"
import { route } from "../../../../../server/http"
import { storageOf } from "../../../../../server/storage"

export const maxDuration = 60

/** The same pages as a file, to print or, with `save=1`, to keep. */
export const GET = route(
  { feature: "signed_in" },
  ({ query, viewer, params }) =>
    reportPdf(params.id ?? "", query, storageOf(viewer))
)
