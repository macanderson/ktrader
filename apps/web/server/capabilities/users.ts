/**
 * The users of ktrader for the super user's agent. `../users/service.ts` does the work, as for the page
 * "Users" of the settings. Every change asks `askedProblem` first: the owner has to have asked for it in the chat.
 */
import type { InputOf } from "@ktrader/capabilities/registry"

import { fullName, type ListedUser } from "../../lib/users/api"
import type { Answer } from "../http"
import {
  botsProblem,
  changeUsers,
  readUsers,
  type UserTools,
} from "../users/service"

import { askedProblem, type Wanted } from "./asked-words"
import { detail, plan } from "./change-words"
import { type Changes, type Context, no, type Readers, yes } from "./handler"

type UserChangeName =
  | "user_add"
  | "user_invite_again"
  | "user_rename"
  | "user_switch_off"
  | "user_switch_on"

const NOT_ALLOWED = no(
  403,
  "not_allowed",
  "Only the super user looks after the users."
)

const stated = ({ said, problem }: { said: string; problem: string | null }) =>
  problem === null ? said : `${said} ${problem}`

async function run(
  { tools }: Context,
  change: Parameters<typeof changeUsers>[1]
): Promise<Answer<string>> {
  if (!tools.users) return NOT_ALLOWED
  const done = await changeUsers(tools.users, change)
  return done.ok ? yes(stated(done.value)) : done
}

/** Finds the user that a change is about, once it is clear that the owner means them. */
async function meant(
  id: string,
  { tools, words }: Context,
  more: Wanted = {}
): Promise<Answer<{ users: UserTools; user: ListedUser }>> {
  if (!tools.users) return NOT_ALLOWED
  // Nobody learns from this who is on the list.
  const early = askedProblem(words, {})
  if (early) return early
  const { users } = await readUsers(tools.users)
  const user = users.find((one) => one.id === id)
  if (!user)
    return no(404, "no_such_user", "There is no such user. users_list has all.")
  const isOnly =
    users.filter(
      ({ firstName }) =>
        firstName.toLowerCase() === user.firstName.toLowerCase()
    ).length === 1
  const problem = askedProblem(words, {
    ...more,
    person: [
      { kind: "name", text: fullName(user) },
      // Two with one first name: the owner has to say which.
      ...(isOnly ? [{ kind: "name" as const, text: user.firstName }] : []),
      ...(user.email ? [{ kind: "email" as const, text: user.email }] : []),
    ],
  })
  return problem ?? yes({ users: tools.users, user })
}

const details = ({
  email,
  ...names
}: Pick<ListedUser, "firstName" | "lastName" | "email">) => [
  detail("User", fullName(names)),
  ...(email ? [detail("Email address", email)] : []),
]

async function planFor(
  id: string,
  context: Context,
  words: (name: string) => string,
  more?: Wanted
) {
  const found = await meant(id, context, more)
  if (!found.ok) return found
  const { user } = found.value
  return plan(words(fullName(user)), ...details(user))
}

const BOTS_THEN: Record<
  NonNullable<InputOf<"user_switch_off">["bots"]>,
  string
> = { stop: "They stop", keep: "They go on trading" }

export const userReaders: Pick<Readers, "users_list"> = {
  users_list: async (_, { tools }) =>
    tools.users ? yes(await readUsers(tools.users)) : NOT_ALLOWED,
}

export const userChanges: Pick<Changes, UserChangeName> = {
  user_add: {
    prepare: ({ firstName, lastName, email }, { tools, words }) =>
      Promise.resolve(
        tools.users
          ? (askedProblem(words, { email }) ??
              plan(
                `Add ${fullName({ firstName, lastName })} as a user and send an invitation`,
                ...details({ firstName, lastName, email }),
                detail(
                  "Gets",
                  "An empty account of their own, and none of yours"
                )
              ))
          : NOT_ALLOWED
      ),
    run: (input, context) => run(context, { kind: "add", ...input }),
  },
  user_invite_again: {
    prepare: ({ id }, context) =>
      planFor(id, context, (name) => `Send ${name} the invitation again`),
    run: ({ id }, context) => run(context, { kind: "invite_again", id }),
  },
  user_rename: {
    prepare: ({ id, firstName, lastName }, context) =>
      planFor(
        id,
        context,
        (name) =>
          `Change the name of ${name} to ${fullName({ firstName, lastName })}`,
        { names: [firstName, lastName] }
      ),
    run: (input, context) => run(context, { kind: "rename", ...input }),
  },
  user_switch_off: {
    async prepare({ id, bots }, context) {
      const found = await meant(id, context, { bots: bots !== undefined })
      if (!found.ok) return found
      const { users, user } = found.value
      const problem = await botsProblem(users, id, bots)
      if (problem) return problem
      return plan(
        `Switch ${fullName(user)} off and sign them out everywhere`,
        ...details(user),
        ...(bots ? [detail("Their bots", BOTS_THEN[bots])] : [])
      )
    },
    run: (input, context) => run(context, { kind: "switch_off", ...input }),
  },
  user_switch_on: {
    prepare: ({ id }, context) =>
      planFor(id, context, (name) => `Switch ${name} on again`),
    run: ({ id }, context) => run(context, { kind: "switch_on", id }),
  },
}
