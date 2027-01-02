/**
 * Whether a session of the super user still counts, or was ended with "Sign out everywhere".
 *
 * THE OWNER IS NEVER LOCKED OUT. A session counts while nothing says otherwise: also when the database
 * does not answer, takes too long, or does not have the table yet. A member's session is the other way
 * round: `memberOfSession` has to find them. A session made with the access key after the sign-out counts.
 */
import type { Viewer } from "@ktrader/db"
import { sessionsFrom } from "@ktrader/db/sign-in-links"

import { withOwnRows } from "./storage"

/** A page asks many times at once. So long the last answer is good enough on another machine. */
const LOOK_AGAIN_MS = 5_000
const LONGEST_MS = 1_500

/** From when on a session counts, as it was last heard. */
let heard = { from: 0, untilTs: 0 }
let looking: Promise<void> | null = null

async function look(owner: () => Promise<Viewer>): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("too late")), LONGEST_MS)
  })
  const answer = withOwnRows(await owner(), sessionsFrom)
  // Nobody waits for it any more once it is late.
  answer.catch(() => undefined)
  const from = await Promise.race([answer, late])
    // Whatever broke is in the log of what the page reads next. What was heard before still holds.
    .catch(() => heard.from)
    .finally(() => clearTimeout(timer))
  heard = { from, untilTs: Date.now() + LOOK_AGAIN_MS }
}

/**
 * @param sinceTs When the session began. Undefined without a cookie, and then there is nothing to end.
 * @param owner Who the owner is: `app/owner.ts` is the one place that looks that up.
 */
export async function ownerSessionStands(
  sinceTs: number | undefined,
  owner: () => Promise<Viewer>
): Promise<boolean> {
  if (sinceTs === undefined) return true
  if (Date.now() >= heard.untilTs)
    await (looking ??= look(owner).finally(() => {
      looking = null
    }))
  return sinceTs >= heard.from
}

/** After a change of it on this machine. */
export const lookAgain = (): void => {
  heard = { ...heard, untilTs: 0 }
}
