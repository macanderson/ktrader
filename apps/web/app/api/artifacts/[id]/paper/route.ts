import { paperShown } from "../../../../../server/artifacts/answers"
import { route } from "../../../../../server/http"
import { storageOf } from "../../../../../server/storage"

/** The pages as they come out of the printer: `PaperShown`. The choices are those of `PaperAsk`. */
export const GET = route(
  { feature: "signed_in" },
  ({ query, viewer, params }) =>
    paperShown(params.id ?? "", query, storageOf(viewer))
)
