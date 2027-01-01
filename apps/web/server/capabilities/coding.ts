/**
 * Coding sessions on Stella's server (`apps/stella`): work on code that goes on by itself up to
 * a merged pull request, several at once. Nothing of them is kept here, the server has it all.
 */
import {
  type CodingServer,
  type CodingSession,
  connectCoding,
} from "@ktrader/agent/sessions"
import type { Effort } from "@ktrader/agent/provider"
import { StellaError } from "@ktrader/agent/stella"
import type {
  ChangeName,
  InputOf,
  ReaderName,
} from "@ktrader/capabilities/registry"

import { EFFORT_NAMES } from "../../lib/agent/provider"
import { modelForCoding } from "../agent/provider"
import { missingForAgent } from "../agent/settings"
import type { Answer } from "../http"
import { detail, plan } from "./change-words"
import { beginWith, saidBefore, studyTask } from "./experiment-runs"
import { type Changes, type Context, no, type Readers, yes } from "./handler"
import { at } from "./plain"
import { STUDY_REPOSITORY } from "./study-runs"

/** Stella's server of this deployment. Null when none is set. */
export function codingServer(
  env: Readonly<Record<string, string | undefined>>
): CodingServer | null {
  if (missingForAgent(env).length > 0) return null
  return connectCoding({
    url: env.STELLA_URL?.trim() ?? "",
    token: env.STELLA_TOKEN?.trim() ?? "",
  })
}

/** Asks the server. What it refuses goes to the caller in its own words. */
async function ask<T>(
  { tools }: Context,
  work: (server: CodingServer) => Promise<T>
): Promise<Answer<T>> {
  if (tools.coding === null)
    return no(
      503,
      "no_coding",
      `There is no server for coding sessions here. Set ${missingForAgent(tools.env).join(" and ")}, then deploy again.`
    )
  try {
    return yes(await work(tools.coding))
  } catch (error) {
    if (!(error instanceof StellaError)) throw error
    const { status, message } = error
    // Its 401 means that the password here is wrong, not that the caller has to sign in.
    return no(
      status === 400 || status === 404 || status === 409 ? status : 502,
      "coding",
      message
    )
  }
}

const plainSession = ({ createdTs, updatedTs, ...rest }: CodingSession) => ({
  ...rest,
  created: at(createdTs),
  updated: at(updatedTs),
})

/** Enough to know the task again. The input beside it in the log has all of it. */
const MOST_SHOWN = 600
const shortened = (text: string): string =>
  text.length <= MOST_SHOWN ? text : `${text.slice(0, MOST_SHOWN)}…`

/** The session that a change is about, without anything that moves while it works. */
async function meant(id: string, context: Context) {
  const answer = await ask(context, (server) =>
    server.read(id, Number.MAX_SAFE_INTEGER)
  )
  if (!answer.ok) return answer
  const { title, repository, branch } = answer.value.session
  return yes([
    detail("Session", `${title} (${id})`),
    detail("Repository", repository),
    detail("Branch", branch),
  ])
}

export const codingReaders: Pick<
  Readers,
  Extract<ReaderName, `coding_${string}`>
> = {
  async coding_list(_, context) {
    const answer = await ask(context, (server) => server.list())
    if (!answer.ok) return answer
    const { sessions, lacks } = answer.value
    return yes({ sessions: sessions.map(plainSession), lacks })
  },
  async coding_read({ id, after }, context) {
    const answer = await ask(context, (server) => server.read(id, after))
    if (!answer.ok) return answer
    const { session, ...rest } = answer.value
    return yes({ session: plainSession(session), ...rest })
  },
}

/** Which model works. What was not asked for comes from the settings of the agent. */
async function modelFor(
  {
    model,
    effort,
  }: { model?: string | undefined; effort?: Effort | undefined },
  { tools, viewer }: Context
): Promise<Answer<{ model: string; effort: Effort | null }>> {
  if (model !== undefined) return yes({ model, effort: effort ?? null })
  const own = await modelForCoding({ ...tools, viewer })
  return own
    ? yes({ ...own, effort: effort ?? own.effort })
    : no(
        400,
        "bad_request",
        'Coding sessions do not know the provider of the agent. Give "model", such as anthropic/claude-opus-5-6.'
      )
}

/** What a session gets to do. With an experiment that is its plan, in the repository of the studies. */
async function workOf(
  input: InputOf<"coding_start">,
  context: Context
): Promise<Answer<{ title: string; repository: string; task: string }>> {
  const { experiment, title = "", task = "" } = input
  const { repository = "macanderson/ktrader" } = input
  if (experiment === undefined) return yes({ title, repository, task })
  const told = await studyTask(experiment, input.task, context)
  return told.ok
    ? yes({
        title: input.title ?? `Experiment ${experiment}`,
        repository: input.repository ?? STUDY_REPOSITORY,
        task: told.value,
      })
    : told
}

export const codingChanges: Pick<
  Changes,
  Extract<ChangeName, `coding_${string}`>
> = {
  coding_start: {
    async prepare(input, context) {
      const reached = await ask(context, () => Promise.resolve(null))
      if (!reached.ok) return reached
      const chosen = await modelFor(input, context)
      if (!chosen.ok) return chosen
      const { model, effort } = chosen.value
      const work = await workOf(input, context)
      if (!work.ok) return work
      const { title, repository, task } = work.value
      return plan(
        `Start a coding session: ${title}.`,
        detail("Repository", repository),
        detail("Starts from", input.base ?? "The default branch"),
        detail("Model", model),
        detail("Effort", effort === null ? "Not sent" : EFFORT_NAMES[effort]),
        detail("Task", shortened(task))
      )
    },
    async run(input, context) {
      const chosen = await modelFor(input, context)
      if (!chosen.ok) return chosen
      const { base, experiment } = input
      // Two sessions on one experiment would do the same work and add its numbers twice.
      const before =
        experiment === undefined
          ? null
          : await saidBefore(
              "coding_start",
              input,
              context,
              "To start another session on purpose, say in task what it does differently."
            )
      if (before !== null) return yes(before)
      const work = await workOf(input, context)
      if (!work.ok) return work
      const { title, repository, task } = work.value
      const answer = await ask(context, (server) =>
        server.start({ title, repository, base, prompt: task, ...chosen.value })
      )
      if (!answer.ok) return answer
      const { id, branch } = answer.value
      const missed =
        experiment === undefined
          ? ""
          : await beginWith(experiment, `coding session ${id}`, context)
      return yes(`Started the session ${id} on the branch ${branch}.${missed}`)
    },
  },

  coding_send: {
    async prepare({ id, text }, context) {
      const session = await meant(id, context)
      return session.ok
        ? plan(
            "Send a message to a coding session.",
            ...session.value,
            detail("Message", shortened(text))
          )
        : session
    },
    async run({ id, text }, context) {
      const answer = await ask(context, (server) => server.send(id, text))
      return answer.ok ? yes("Sent the message.") : answer
    },
  },

  coding_stop: {
    async prepare({ id }, context) {
      const session = await meant(id, context)
      return session.ok
        ? plan("Stop a coding session.", ...session.value)
        : session
    },
    async run({ id }, context) {
      const answer = await ask(context, (server) => server.stop(id))
      return answer.ok
        ? yes("Stopped the session. A message lets it go on.")
        : answer
    },
  },
}
