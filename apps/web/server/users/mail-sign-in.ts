/** The three steps of `sign-in.ts` with the real storage, clock and mail, for their routes. */
import { deploymentLock } from "../../lib/owner/deployment"
import { sharedLimiter } from "../limits"
import { mailer } from "../mail/send"
import { waitUntil } from "../running"
import { systemDocuments } from "../storage"

import { LIMIT_MS, MAILS_TO_ONE, mailSignIn, TRIES_FROM_ONE } from "./sign-in"
import { asOperator } from "./store"

const now = () => Date.now()
const limiter = (name: string, most: number) =>
  sharedLimiter({ name, most, withinMs: LIMIT_MS, now, store: systemDocuments })

export const byMail = mailSignIn({
  lock: deploymentLock,
  now,
  mailer,
  asOperator: asOperator("sign-in"),
  after: waitUntil,
  limits: {
    to: limiter("sign-in-mail", MAILS_TO_ONE),
    asks: limiter("sign-in-ask", TRIES_FROM_ONE),
    presses: limiter("sign-in-link", TRIES_FROM_ONE),
    types: limiter("sign-in-code", TRIES_FROM_ONE),
  },
})
