import { reportShown } from "../../../../server/artifacts/answers"
import { route } from "../../../../server/http"
import { storageOf } from "../../../../server/storage"

/** One report and the page for its frame: `ReportShown`. `version` names an older one, `ink` the look. */
export const GET = route(
  { feature: "signed_in" },
  ({ query, viewer, params }) =>
    reportShown(params.id ?? "", query, storageOf(viewer))
)
