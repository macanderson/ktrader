/**
 * Whose settings this browser keeps. They are stored under the id of the
 * account, so two people who use one browser never find each other's.
 *
 * The id comes in a cookie that the proxy sets with a page when it is missing or
 * names somebody else, and that ends with signing out. A page can read it, so it knows whose settings to show
 * before it asks the server anything. It only chooses a place in this browser:
 * what the server gives out goes by the session alone.
 */

/** What the settings need of the browser's storage. */
export type SettingsStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "key" | "length"
>

export const ACCOUNT_COOKIE = "ktrader-account"
/**
 * The most a browser keeps. The proxy does not renew the cookie, so it has to outlast every
 * session: a cookie that ran out looks like signing out, and that clears the settings.
 */
const DAYS_400 = 400 * 24 * 60 * 60

/** An id that is safe in a cookie and in a name. */
const ID = /^[\w.-]{1,128}$/

/** The account named in `document.cookie`. Null when there is none. */
export function accountIn(cookies: string): string | null {
  for (const pair of cookies.split(";")) {
    const [name, value] = pair.trim().split("=")
    if (name === ACCOUNT_COOKIE && value !== undefined && ID.test(value))
      return value
  }
  return null
}

/** The account this page was served for. Null on the server and on the sign-in page. */
export function accountHere(): string | null {
  try {
    return typeof document === "undefined" ? null : accountIn(document.cookie)
  } catch {
    // Some privacy settings forbid even looking.
    return null
  }
}

/** The `Set-Cookie` line that names the account. Empty to end it. */
export function accountCookie(id: string, secure: boolean): string {
  const value = ID.test(id) ? id : ""
  return [
    `${ACCOUNT_COOKIE}=${value}`,
    "Path=/",
    `Max-Age=${value === "" ? 0 : DAYS_400}`,
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ")
}

const PREFIX = "ktrader.account."
export const settingsKey = (account: string): string =>
  `${PREFIX}${account}.settings`
/** The names of the settings that the account has not got yet. */
export const unsavedKey = (account: string): string =>
  `${PREFIX}${account}.unsaved`

/** Where a tab keeps its copy of the conversation with the agent, in `sessionStorage`. */
export const chatKey = (account: string): string => `${PREFIX}${account}.chat`

/** Before there were accounts, these were kept under these names. */
const UNNAMED = "ktrader.settings"
const UNNAMED_UNSAVED = "ktrader.settings.unsaved"
const UNNAMED_CHAT = "ktrader-agent"
/** They can only be this account's: it was the only one. It is the super user's. */
export const FIRST_ACCOUNT = "owner"

/**
 * Makes the browser's storage hold the settings, or the conversation, of `account` and of
 * nobody else. Null, which is the sign-in page after signing out, clears everybody's.
 * Settings from before there were accounts move to the first account, once,
 * and go when somebody else signs in.
 */
export function keepOnly(
  storage: SettingsStorage,
  account: string | null
): void {
  const own =
    account === null
      ? []
      : [settingsKey(account), unsavedKey(account), chatKey(account)]
  const names = Array.from({ length: storage.length }, (_, index) =>
    storage.key(index)
  )
  for (const name of names)
    if (name?.startsWith(PREFIX) && !own.includes(name))
      storage.removeItem(name)
  // Nobody has said yet whose browser this is.
  if (account === null) return
  for (const [before, after] of [
    [UNNAMED, settingsKey(account)],
    [UNNAMED_UNSAVED, unsavedKey(account)],
    [UNNAMED_CHAT, chatKey(account)],
  ] as const) {
    const kept = storage.getItem(before)
    if (kept === null) continue
    if (account === FIRST_ACCOUNT && storage.getItem(after) === null)
      storage.setItem(after, kept)
    storage.removeItem(before)
  }
}
