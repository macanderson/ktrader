/** What the page with the users and its address `/api/users` say to each other. */

/** `added`: no invitation went out yet. `invited`: it did, and they have not signed in. */
export type UserState = "added" | "invited" | "active" | "off"

export interface ListedUser {
  /** Of the user. It opens nothing. */
  id: string
  firstName: string
  lastName: string
  email: string | null
  state: UserState
  addedTs: number
  invitedTs: number | null
  /** When they last signed in. Null when they never have. */
  lastTs: number | null
}

export interface UserList {
  /** The newest first. The super user is not among them. */
  users: ListedUser[]
  /** The address that signs the super user in. Null until they enter it. */
  ownEmail: string | null
  /** Whether ktrader can send mail at all. */
  canMail: boolean
}

/** What happens with the bots of somebody who is switched off while they trade. */
export type BotsThen = "stop" | "keep"

export type UserChange =
  | { kind: "add"; firstName: string; lastName: string; email: string }
  | { kind: "invite_again"; id: string }
  | { kind: "rename"; id: string; firstName: string; lastName: string }
  /** Without `bots` it is refused with the reason `bots_trade` while one of theirs trades. */
  | { kind: "switch_off"; id: string; bots?: BotsThen }
  | { kind: "switch_on"; id: string }

export interface Changed {
  /** One sentence: what came of it. */
  said: string
  /** What did not work on the way, such as a mail that was not taken. Null when all of it did. */
  problem: string | null
  list: UserList
}

export const USERS_PATH = "/api/users"
export const OWN_ADDRESS_PATH = "/api/users/own-address"

export const fullName = ({
  firstName,
  lastName,
}: Pick<ListedUser, "firstName" | "lastName">): string =>
  [firstName, lastName].filter(Boolean).join(" ")
