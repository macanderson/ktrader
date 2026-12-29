import { openRoute } from "../../../../server/http"

import { signOut } from "../session"

/** Signs out: ends the session cookie and shows the sign-in page. */
export const POST = openRoute(signOut)
