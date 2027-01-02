import { openRoute } from "../../../../server/http"
import { byMail } from "../../../../server/users/mail-sign-in"

/** The code that the link gave on another device. */
export const POST = openRoute(byMail.type)
