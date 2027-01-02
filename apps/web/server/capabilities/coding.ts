/**
 * Coding sessions on Stella's server (`apps/stella`): work on code that goes on by itself up to
 * a merged pull request, several at once. Nothing of them is kept here, the server has it all.
 */
import type { Effort } from "@ktrader/agent/provider"
import type { CodingSession } from "@ktrader/agent/sessions"
import type {
  ChangeName,
  InputOf,
  ReaderName,
} from "@ktrader/capabilities/registry"

import { EFFORT_NAMES } from "../../lib/agent/provider"
import { modelForCoding } from "../agent/provider"
import {
  codingRows,
  readCoding,
  sendToCoding,
  stopCoding,
  totalCost,
} from "../agent/session-list"
import { pageOf } from "../agent/session-groups"
import type { Answer } from "../http"
import { detail, plan } from "./change-words"
import { askCoding } from "./coding-server"
import { beginWith, saidBefore, studyTask } from "./experiment-runs"
import { type Changes, type Context, no, type Readers, yes } from "./handler"
import { at } from "./plain"
import { STUDY_REPOSITORY } from "./study-runs"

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
  const answer = await askCoding(context, (server) =>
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
  async coding_list({ archived, limit, cursor }, context) {
    const answer = await askCoding(context, (server) => server.list())
    if (!answer.ok) return answer
    const { sessions, lacks } = answer.value
    const { rows, gone } = await codingRows(sessions, context)
    const shown = pageOf(
      rows
        .filter(({ isArchived }) => isArchived === archived)
        .sort((a, b) => b.updatedTs - a.updatedTs || (a.id < b.id ? -1 : 1)),
      limit,
      cursor
    )
    return yes({
      sessions: shown.rows.flatMap(({ id, topic, isArchived }) =>
        sessions
          .filter((session) => session.id === id)
          .map((session) => ({ ...plainSession(session), topic, isArchived }))
      ),
      next: shown.next,
      cost: totalCost(sessions, gone),
      lacks,
    })
  },
  async coding_read({ id, after, last, before }, context) {
    const answer = await readCoding(
      id,
      last === undefined ? { after } : { last, before },
      context
    )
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
      const reached = await askCoding(context, () => Promise.resolve(null))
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
      const answer = await askCoding(context, (server) =>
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
      return sendToCoding(id, text, context)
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
      return stopCoding(id, context)
    },
  },
}
