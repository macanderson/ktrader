import { reportPicture } from "../../../../../server/artifacts/answers"
import { route } from "../../../../../server/http"
import { storageOf } from "../../../../../server/storage"

/** The first page as a picture, for the card in the library. */
export const GET = route(
  { feature: "signed_in" },
  ({ query, viewer, params }) =>
    reportPicture(params.id ?? "", query, storageOf(viewer))
)
