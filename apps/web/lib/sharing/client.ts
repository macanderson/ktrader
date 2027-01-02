/** What the pages of sharing ask of the server. Every failure is an `AgentProblem` with a sentence. */
import { ask, post } from "../agent/client"
import type { Heard } from "../poll"

import type {
  SharedShown,
  SharedStartAsked,
  SharingAsked,
  SharingShown,
} from "./api"
import { wordsOf } from "../agent/client"

const SHARING = "/api/sharing"
const SHARED = "/api/shared"

const answerOf = async <T>(answer: Promise<Response>): Promise<T> =>
  (await (await answer).json()) as T

export const readSharing = (): Promise<SharingShown> =>
  answerOf(ask(SHARING, { cache: "no-store" }))

/** Answers with one sentence. */
export const changeSharing = (asked: SharingAsked): Promise<string> =>
  answerOf(ask(SHARING, post(asked)))

export async function readShared(): Promise<Heard<SharedShown>> {
  try {
    return {
      ok: true,
      value: await answerOf<SharedShown>(ask(SHARED, { cache: "no-store" })),
    }
  } catch (error) {
    return { ok: false, refusal: { error: wordsOf(error) } }
  }
}

export const startShared = (asked: SharedStartAsked): Promise<string> =>
  answerOf(ask(`${SHARED}/start`, post(asked)))

export const stopShared = (): Promise<string> =>
  answerOf(ask(`${SHARED}/stop`, post({})))
