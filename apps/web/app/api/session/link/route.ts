import { openRoute } from "../../../../server/http"
import { byMail } from "../../../../server/users/mail-sign-in"

/** The press on the page behind a link: a session, or a code for the browser that asked. */
export const POST = openRoute(byMail.press)
