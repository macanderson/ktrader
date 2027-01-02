import { senderOf } from "../../../lib/owner/sender"
import {
  changeLibrary,
  isLibraryChange,
  libraryShown,
} from "../../../server/artifacts/answers"
import { refuse, route } from "../../../server/http"
import { storageOf } from "../../../server/storage"

/** The reports of whoever asks: `LibraryShown`. */
export const GET = route({ feature: "signed_in" }, ({ query, viewer }) =>
  libraryShown(query, storageOf(viewer), Date.now())
)

/** Renames or deletes one: `LibraryChange`. Agents have `artifact_rename` and `artifact_delete`. */
export const POST = route(
  { feature: "signed_in", changes: true, body: isLibraryChange },
  ({ request, viewer, body }) =>
    senderOf(request.headers) === "this_site"
      ? changeLibrary(body, storageOf(viewer))
      : refuse(403, {
          reason: "not_a_page",
          error: "Reports can be changed on ktrader's own pages alone.",
        })
)
