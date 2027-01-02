/** What the page with the users asks of the server. A failure is an `AgentProblem` with a sentence for the owner. */
import { ask, post } from "../agent/client"

import {
  type Changed,
  OWN_ADDRESS_PATH,
  type UserChange,
  type UserList,
  USERS_PATH,
} from "./api"

const answerOf = async <T>(answer: Promise<Response>): Promise<T> =>
  (await (await answer).json()) as T

export const readUserList = (): Promise<UserList> =>
  answerOf(ask(USERS_PATH, { cache: "no-store" }))

export const changeUserList = (change: UserChange): Promise<Changed> =>
  answerOf(ask(USERS_PATH, post(change)))

export const saveOwnAddress = (email: string): Promise<Changed> =>
  answerOf(ask(OWN_ADDRESS_PATH, post({ email })))
