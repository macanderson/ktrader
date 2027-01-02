/**
 * The users of ktrader, as the super user looks after them: on the page "Users" of the settings
 * (`app/api/users/route.ts`) and through the agent (`../capabilities/users.ts`). Both come here.
 *
 * Each user gets a tenant of their own that is empty: no key, no bot, no strategy. Nobody is deleted: a
 * user is switched off, which ends their sessions at once, and can be switched on again.
 */
import { randomUUID } from "node:crypto"

import {
  type DocumentStore,
  getProfile,
  isSuperUser,
  type Viewer,
} from "@ktrader/db"
import { renameAccount, setAccountState } from "@ktrader/db/accounts"
import { OWNER_ACCOUNT } from "@ktrader/db/schema-base"
import {
  callOffLinks,
  endSessions,
  noteInvited,
} from "@ktrader/db/sign-in-links"
import { tenantOf } from "@ktrader/db/tenant"
import {
  createTenant,
  emailForm,
  findUserByEmail,
  listUserProfiles,
  type ListedUser as Row,
  listUsers,
  saveUserProfile,
} from "@ktrader/db/tenant-users"
import { type OperatorScope, within } from "@ktrader/db/tenancy"

import { isEmail } from "../../lib/owner/email"
import {
  type BotsThen,
  type Changed,
  fullName,
  type ListedUser,
  type UserChange,
  type UserList,
} from "../../lib/users/api"
import type { Answer } from "../http"
import { logError } from "../log"
import { mailer, type Mailer } from "../mail/send"
import { invitationMail } from "../mail/texts"
import { lookAgain } from "../owner-sessions"
import { storageOf } from "../storage"

import { stopAll, tradingBotsOf } from "./bots"
import { type AsOperator, asOperator, StoreError } from "./store"

export interface UserTools {
  /** The super user. */
  viewer: Viewer
  now(): number
  newId(): string
  asOperator: AsOperator
  mailer(): Mailer | null
  /** The documents of one tenant. */
  storeOf(tenant: Viewer): DocumentStore
}

/** Throws for anybody but the super user, whatever a route or a capability let through. */
export function userTools(viewer: Viewer): UserTools {
  if (!isSuperUser(viewer))
    throw new Error("Only the super user looks after the users.")
  return {
    viewer,
    now: () => Date.now(),
    newId: randomUUID,
    asOperator: asOperator(viewer.userId),
    mailer,
    storeOf: (tenant) => storageOf(tenant).store,
  }
}

const no = (status: number, reason: string, error: string): Answer<never> => ({
  ok: false,
  status,
  refusal: { reason, error },
})
const NO_SUCH_USER = no(
  404,
  "no_such_user",
  "There is no such user. Load the list again."
)
const TAKEN = no(
  409,
  "email_taken",
  "This email address is on the list already. Everybody needs an address of their own."
)
const BAD_EMAIL = no(
  400,
  "bad_email",
  "That is not a whole email address. It looks like name@example.com."
)
const IS_OFF = no(
  409,
  "switched_off",
  "This user is switched off. Switch them on first."
)
export const CANNOT_MAIL =
  'ktrader cannot send mail yet. What has to be set up is in docs/architecture.md, under "Signing in by mail".'
const MAIL_FAILED =
  "The invitation was not sent, because the mail service did not take it. Check the address, then send it again."

/** A double press sends one mail. */
const INVITE_AGAIN_MS = 60_000
const LONGEST_NAME = 60

const stateOf = ({ state, invitedTs, firstTs }: Row): ListedUser["state"] => {
  if (state !== "active") return "off"
  if (firstTs !== null) return "active"
  return invitedTs === null ? "added" : "invited"
}
const listed = (row: Row): ListedUser => ({
  id: row.userId,
  firstName: row.firstName,
  lastName: row.lastName,
  email: row.email,
  state: stateOf(row),
  addedTs: row.createdTs,
  invitedTs: row.invitedTs,
  lastTs: row.lastTs,
})

export const readUsers = ({
  asOperator: open,
  mailer: mail,
}: Pick<UserTools, "asOperator" | "mailer">): Promise<UserList> =>
  open("list the users", async (scope) => {
    const rows = await listUsers(scope)
    const profiles = await listUserProfiles(scope)
    const own = profiles.find(({ accountId }) => accountId === OWNER_ACCOUNT)
    return {
      users: rows.map(listed),
      ownEmail: own?.email ?? null,
      canMail: mail() !== null,
    }
  })

/** A name on one line, without what no name has. Null when it cannot be one. */
function nameOf(text: string): string | null {
  const name = text.trim().replace(/ +/g, " ")
  return name.length <= LONGEST_NAME && !/[\p{Cc}\p{Cf}<>@/\\]/u.test(name)
    ? name
    : null
}

/** Both names as they are kept, or why not. */
function namesOf(sent: {
  firstName: string
  lastName: string
}): Answer<{ firstName: string; lastName: string }> {
  const firstName = nameOf(sent.firstName)
  const lastName = nameOf(sent.lastName)
  if (!firstName || lastName === null)
    return no(
      400,
      "bad_name",
      `Give a first name. Each name has at most ${LONGEST_NAME} letters, and none of these signs: < > @ / \\`
    )
  return { ok: true, value: { firstName, lastName } }
}

/** What a change says, without the list, which only a page wants. */
type Said = Pick<Changed, "said" | "problem">
const said = (text: string, problem: string | null = null): Answer<Said> => ({
  ok: true,
  value: { said: text, problem },
})

const one = async (scope: OperatorScope, id: string): Promise<Row | null> =>
  (await listUsers(scope, id))[0] ?? null

const findUser = (tools: UserTools, id: string): Promise<Row | null> =>
  tools.asOperator("look a user up", (scope) => one(scope, id))

/** Sends the invitation and notes it. Answers with what went wrong, or null. */
async function invite(tools: UserTools, user: Row): Promise<string | null> {
  const mail = tools.mailer()
  if (!mail) return CANNOT_MAIL
  if (!user.email) return MAIL_FAILED
  const { name } = await getProfile(tools.viewer)
  try {
    await mail.send(
      invitationMail({
        to: user.email,
        firstName: user.firstName,
        from: name,
        site: mail.site,
      })
    )
  } catch (error) {
    logError("sending an invitation", error)
    return MAIL_FAILED
  }
  await tools.asOperator("note an invitation", (scope) =>
    noteInvited(scope, user, tools.now())
  )
  return null
}

async function add(
  tools: UserTools,
  sent: { firstName: string; lastName: string; email: string }
): Promise<Answer<Said>> {
  const names = namesOf(sent)
  if (!names.ok) return names
  const email = emailForm(sent.email)
  if (!isEmail(email)) return BAD_EMAIL
  const ids = {
    accountId: `t${tools.newId().replaceAll("-", "")}`,
    userId: `u${tools.newId().replaceAll("-", "")}`,
  }
  let user: Row | null
  try {
    user = await tools.asOperator("add a user", async (scope) => {
      if (await findUserByEmail(scope, email)) return null
      await createTenant(scope, { ...ids, ...names.value, email }, tools.now())
      return one(scope, ids.userId)
    })
  } catch (error) {
    // Two at the same moment: the database lets one of them have the address.
    if (error instanceof StoreError && error.isTaken) return TAKEN
    throw error
  }
  if (!user) return TAKEN
  const problem = await invite(tools, user)
  return said(
    problem === null
      ? `${fullName(user)} is added, and the invitation is on its way.`
      : `${fullName(user)} is added. No invitation went out.`,
    problem
  )
}

async function inviteAgain(
  tools: UserTools,
  { id }: { id: string }
): Promise<Answer<Said>> {
  const user = await findUser(tools, id)
  if (!user) return NO_SUCH_USER
  if (user.state !== "active") return IS_OFF
  if (user.invitedTs !== null && tools.now() - user.invitedTs < INVITE_AGAIN_MS)
    return no(
      429,
      "just_invited",
      "An invitation went out less than a minute ago. Wait a moment, then send it again."
    )
  const problem = await invite(tools, user)
  return problem === null
    ? said(`The invitation to ${fullName(user)} is on its way.`)
    : no(503, "no_mail", problem)
}

async function rename(
  tools: UserTools,
  { id, ...sent }: { id: string; firstName: string; lastName: string }
): Promise<Answer<Said>> {
  const names = namesOf(sent)
  if (!names.ok) return names
  return tools.asOperator("correct the name of a user", async (scope) => {
    const user = await one(scope, id)
    if (!user) return NO_SUCH_USER
    const { accountId, userId, email } = user
    await saveUserProfile(scope, { accountId, userId, email, ...names.value })
    await renameAccount(within(scope, accountId), fullName(names.value))
    return said(`The name is now ${fullName(names.value)}.`)
  })
}

const tenantOfUser = ({ accountId, userId }: Row): Viewer => ({
  accountId,
  userId,
  role: "member",
})

/** Bots of theirs trade, or nobody can tell, and the super user has not chosen what happens with them. */
function askAboutBots(
  name: string,
  bots: readonly { name: string }[] | null
): Answer<never> {
  if (bots === null)
    return no(
      409,
      "bots_trade",
      `Whether bots of ${name} trade right now could not be read. Choose whether they stop.`
    )
  const names = bots.map((bot) => bot.name).join(", ")
  return no(
    409,
    "bots_trade",
    bots.length === 1
      ? `${name} has a bot that trades right now: ${names}. Choose whether it stops.`
      : `${name} has ${bots.length} bots that trade right now: ${names}. Choose whether they stop.`
  )
}

/** What keeps somebody from being switched off, without doing it. Null when nothing does. */
export async function botsProblem(
  tools: UserTools,
  id: string,
  then: BotsThen | undefined
): Promise<Answer<never> | null> {
  const read = await readSwitchOff(tools, id)
  if (!read.ok) return read
  const { bots, user } = read.value
  return then === undefined && bots?.length !== 0
    ? askAboutBots(fullName(user), bots)
    : null
}

async function readSwitchOff(tools: UserTools, id: string) {
  const user = await findUser(tools, id)
  if (!user) return NO_SUCH_USER
  if (user.state !== "active")
    return no(409, "switched_off", "This user is switched off already.")
  const store = tools.storeOf(tenantOfUser(user))
  const bots = await tradingBotsOf(store, tenantOfUser(user))
  return { ok: true as const, value: { user, store, bots } }
}

async function switchOff(
  tools: UserTools,
  { id, bots: then }: { id: string; bots?: BotsThen }
): Promise<Answer<Said>> {
  const read = await readSwitchOff(tools, id)
  if (!read.ok) return read
  const { user, store, bots } = read.value
  const name = fullName(user)
  if (then === undefined && bots?.length !== 0) return askAboutBots(name, bots)
  await tools.asOperator("switch a user off", async (scope) => {
    await setAccountState(scope, user.accountId, "suspended")
    await endSessions(scope, user, tools.now())
  })
  const done = `${name} is switched off and signed out everywhere.`
  if (then !== "stop") {
    const goOn = bots?.length ? " Their bots go on trading." : ""
    return said(done + goOn)
  }
  if (bots === null)
    return said(
      done,
      "Their bots could not be read, so none was stopped. Look at the storage, then switch the user on and off again."
    )
  const failed = await stopAll(store, bots, {
    now: tools.now(),
    newId: tools.newId,
    by: tools.viewer.userId,
  })
  return said(
    bots.length > failed.length ? `${done} Their bots stop.` : done,
    failed.length === 0
      ? null
      : `These bots could not be stopped and may go on trading: ${failed.join(", ")}.`
  )
}

async function switchOn(
  tools: UserTools,
  { id }: { id: string }
): Promise<Answer<Said>> {
  return tools.asOperator("switch a user on", async (scope) => {
    const user = await one(scope, id)
    if (!user) return NO_SUCH_USER
    if (user.state === "active")
      return no(409, "switched_on", "This user is switched on already.")
    if (user.state === "closed")
      return no(409, "closed", "This account was closed for good.")
    await setAccountState(scope, user.accountId, "active")
    return said(`${fullName(user)} is switched on and can sign in again.`)
  })
}

/** Makes one change. The caller has made sure that the super user asks, and writes it down. */
export function changeUsers(
  tools: UserTools,
  change: UserChange
): Promise<Answer<Said>> {
  switch (change.kind) {
    case "add":
      return add(tools, change)
    case "invite_again":
      return inviteAgain(tools, change)
    case "rename":
      return rename(tools, change)
    case "switch_off":
      return switchOff(tools, change)
    case "switch_on":
      return switchOn(tools, change)
  }
}

/**
 * The address that signs the super user in by mail. On the page alone: whoever could change it through the
 * agent could send the link to themselves. An empty one switches the way in by mail off for them.
 */
export async function saveOwnAddress(
  tools: UserTools,
  sent: string
): Promise<Answer<Said>> {
  const email = sent.trim() === "" ? null : emailForm(sent)
  if (email !== null && !isEmail(email)) return BAD_EMAIL
  const { name } = await getProfile(tools.viewer)
  const [firstName = "", ...rest] = name.split(" ")
  return tools.asOperator(
    "save the address of the super user",
    async (scope) => {
      const found = email === null ? null : await findUserByEmail(scope, email)
      if (found && found.accountId !== OWNER_ACCOUNT) return TAKEN
      const owner = { accountId: OWNER_ACCOUNT, userId: tools.viewer.userId }
      // A link that went to the address of before opens nothing any more: that one could have been wrong.
      await callOffLinks(scope, owner, tools.now())
      await saveUserProfile(scope, {
        ...owner,
        email,
        firstName,
        lastName: rest.join(" "),
      })
      return said(
        email === null
          ? "Your address is taken out. You sign in with the access key."
          : "Your address is saved. You can sign in with it, and with the access key as before."
      )
    }
  )
}

/** Ends every session of whoever asks, on every device. */
export async function endSessionsOf(
  viewer: Viewer,
  open: AsOperator = asOperator(viewer.userId),
  now = Date.now()
): Promise<void> {
  await open("sign somebody out everywhere", (scope) =>
    endSessions(
      scope,
      { accountId: tenantOf(viewer), userId: viewer.userId },
      now
    )
  )
  lookAgain()
}
