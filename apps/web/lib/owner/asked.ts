/**
 * The address that this tab asked a link for, while it waits for the link. A phone often drops a page
 * while its owner reads the mail, and the code has to find the same page when they come back. It is gone with the tab.
 */
const KEY = "ktrader-asked"
/** The link and then the code can take this long together: `LINK_MS` and `CODE_MS` in `server/users/sign-in.ts`. */
const WAITS_MS = 25 * 60_000

const listeners = new Set<() => void>()

interface Asked {
  email: string
  ts: number
}

function saved(): Asked | null {
  try {
    const asked = JSON.parse(
      sessionStorage.getItem(KEY) ?? "null"
    ) as Partial<Asked> | null
    return typeof asked?.email === "string" && typeof asked.ts === "number"
      ? { email: asked.email, ts: asked.ts }
      : null
  } catch {
    return null
  }
}

/** For browsers that keep nothing for a page. */
let here: Asked | null = null

export const askedFor = (): string | null => {
  const asked = saved() ?? here
  return asked && Date.now() - asked.ts < WAITS_MS ? asked.email : null
}

/** @param email Null once there is nothing to wait for. */
export function noteAsked(email: string | null): void {
  here = email === null ? null : { email, ts: Date.now() }
  try {
    if (here) sessionStorage.setItem(KEY, JSON.stringify(here))
    else sessionStorage.removeItem(KEY)
  } catch {
    // It is kept in `here`, for as long as this page lives.
  }
  for (const listener of listeners) listener()
}

export function onAsked(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
