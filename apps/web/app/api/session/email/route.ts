import { openRoute } from "../../../../server/http"
import { byMail } from "../../../../server/users/mail-sign-in"

/** Asks for a link by mail. The answer is the same whether or not the address is a user's. */
export const POST = openRoute(byMail.ask)
