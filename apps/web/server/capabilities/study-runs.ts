/**
 * Starts the Study workflow of the private data repository over GitHub's API. It needs
 * `LAB_GITHUB_TOKEN`, a token for that one repository with "Actions: read and write", to start
 * the workflow, and "Contents: read", to see which experiment a study belongs to. The token
 * goes to GitHub alone: no answer, error or line of the log here holds it.
 *
 * The workflow refuses an input that it does not know, so `INPUTS` has to fit the head of
 * `study.yml` there.
 */
import type { Answer } from "../http"
import { withoutSecrets } from "../secrets"

import { no, yes } from "./handler"
import {
  experimentsOf,
  holdsHypothesis,
  hypothesisOf,
  plansAbove,
} from "./study-plans"

export const STUDY_REPOSITORY = "macanderson/ktrader-data"
export const STUDY_PAGE = `https://github.com/${STUDY_REPOSITORY}/actions/workflows/study.yml`
const API = `https://api.github.com/repos/${STUDY_REPOSITORY}`

/**
 * From this version on GitHub always answers a dispatch with 200 and the address of the run.
 * The one before answers 204 without it, unless `return_run_details` is sent, which this one
 * does not know any more:
 * https://docs.github.com/en/rest/about-the-rest-api/breaking-changes
 */
const API_VERSION = "2026-03-10"

const ANSWER_MS = 20_000

export const TOKEN_NEEDS = `"Actions: read and write" and "Contents: read" on ${STUDY_REPOSITORY}`

const INPUTS = ["program", "commit", "arguments", "data"] as const
export interface StudyAsked {
  program: string
  commit?: string | undefined
  arguments?: string | undefined
  data?: string | undefined
}

/** The hypothesis of an experiment in the registry. Null when it has no such experiment. */
type HypothesisOf = (id: string) => Promise<string | null>

export interface Studies {
  /**
   * The commit that this study runs from, all 40 characters. Refused when the workflow would
   * refuse it there, when its plan does not name `experiment`, and when nobody can tell.
   */
  commitFor(
    asked: StudyAsked,
    experiment: string,
    registered: HypothesisOf
  ): Promise<Answer<string>>
  /** Starts it. Answers with the page of the run, or null when GitHub did not name it. */
  start(asked: StudyAsked & { commit: string }): Promise<Answer<string | null>>
}

const refused = (status: number, problem: string): Answer<never> =>
  no(status, "study_not_started", problem)

/** Why the workflow would refuse a study with this plan, or link its run to another experiment. Null when it would not. */
async function planProblem(
  plan: { program: string; path: string; section: string; ids: string[] },
  experiment: string,
  registered: HypothesisOf
): Promise<Answer<never> | null> {
  const { program, path, section, ids } = plan
  if (!ids.includes(experiment))
    return no(
      409,
      "other_experiment",
      ids.length === 0
        ? `program: ${path} names no experiment. Write the line Experiment: \`${experiment}\` into it, push it and send this again with that commit.`
        : `program: ${path} belongs to ${ids.map((id) => `"${id}"`).join(", ")} and not to "${experiment}". Send ${JSON.stringify({ id: ids[0], program })} to run it for that one, or name a program of "${experiment}".`
    )
  // The workflow asks it of every experiment that the plan names.
  for (const id of ids) {
    const hypothesis = await registered(id)
    if (hypothesis === null)
      return no(
        409,
        "not_registered",
        `program: ${path} names the experiment "${id}", which is not registered. Register it with experiment_register, or take it out of the plan, push that and send this again with that commit.`
      )
    if (!holdsHypothesis(section, hypothesis))
      return no(
        409,
        "other_hypothesis",
        `program: the section "Hypothesis" of ${path} does not hold the hypothesis of "${id}" word for word. Write this into it, push it and send this again with that commit: ${hypothesis}`
      )
  }
  return null
}

/** What starts a study on this deployment. Null without a token. */
export function studiesOf(
  env: Readonly<Record<string, string | undefined>>,
  send: typeof fetch = fetch
): Studies | null {
  const token = env.LAB_GITHUB_TOKEN?.trim()
  if (!token) return null

  const ask = (
    path: string,
    accept: string,
    body?: object
  ): Promise<Response | null> =>
    send(`${API}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        accept,
        authorization: `Bearer ${token}`,
        "x-github-api-version": API_VERSION,
        ...(body && { "content-type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(ANSWER_MS),
      redirect: "error",
    }).catch(() => null)

  /** A file of the repository. Null when there is none. */
  const fileAt = async (
    path: string,
    commit: string
  ): Promise<Answer<string | null>> => {
    const answer = await ask(
      `/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${commit}`,
      "application/vnd.github.raw+json"
    )
    if (answer?.status === 404) return yes(null)
    const text = answer?.ok ? await answer.text().catch(() => null) : null
    return text === null ? unread(answer) : yes(text)
  }

  const unread = (answer: Response | null): Answer<never> =>
    answer === null || answer.ok || answer.status >= 500
      ? refused(
          502,
          "GitHub did not answer, so nobody can tell which experiment this study belongs to. No study was started. Send the same call again."
        )
      : refused(
          502,
          `GitHub refused LAB_GITHUB_TOKEN with ${answer.status.toString()}, so no study was started. The token needs ${TOKEN_NEEDS}, and may have run out.`
        )

  return {
    async commitFor({ program, commit }, experiment, registered) {
      const found = await ask(
        `/commits/${commit ?? "main"}`,
        "application/vnd.github.sha"
      )
      if (commit !== undefined && found?.status === 422)
        return refused(
          404,
          `commit: GitHub shows no commit ${commit} in ${STUDY_REPOSITORY}. Push it, and send git rev-parse HEAD. Or leave commit out for the newest of main.`
        )
      const sha = found?.ok ? (await found.text().catch(() => "")).trim() : ""
      if (!/^[0-9a-f]{40}$/.test(sha)) return unread(found)
      const there = await fileAt(program, sha)
      if (!there.ok) return there
      if (there.value === null)
        return no(
          404,
          "no_program",
          `program: there is no ${program} at commit ${sha}. Push it, and send this again with that commit.`
        )
      for (const path of plansAbove(program)) {
        const plan = await fileAt(path, sha)
        if (!plan.ok) return plan
        const section = plan.value === null ? null : hypothesisOf(plan.value)
        if (plan.value === null || section === null) continue
        const problem = await planProblem(
          { program, path, section, ids: experimentsOf(plan.value) },
          experiment,
          registered
        )
        return problem ?? yes(sha)
      }
      return no(
        409,
        "no_study_plan",
        plansAbove(program).length === 0
          ? `program: ${program} is in a folder that the workflow takes for no study, so its run would belong to no experiment. Put it into a folder of its own, such as notes/edge/its-name/, with a PLAN.md beside it.`
          : `program: there is no PLAN.md with a hypothesis above ${program} at commit ${sha}, so nobody can tell which experiment it belongs to. Push one beside it, with the line Experiment: \`${experiment}\` and a section "Hypothesis" that is not empty, and send this again with that commit.`
      )
    },

    async start(asked) {
      const answer = await ask(
        "/actions/workflows/study.yml/dispatches",
        "application/vnd.github+json",
        {
          // The workflow has to be the one of main: a run of another one counts as seen, not as proof.
          ref: "main",
          inputs: Object.fromEntries(
            INPUTS.flatMap((name) => (asked[name] ? [[name, asked[name]]] : []))
          ),
        }
      )
      if (answer === null)
        return refused(
          502,
          `GitHub did not answer, so the study may or may not run. Look at ${STUDY_PAGE} before you start it again.`
        )
      const said = (await answer.json().catch(() => null)) as {
        html_url?: unknown
        message?: unknown
      } | null
      if (answer.ok)
        return yes(typeof said?.html_url === "string" ? said.html_url : null)
      return [401, 403, 404].includes(answer.status)
        ? unread(answer)
        : refused(
            502,
            `GitHub refused to start the study with ${answer.status.toString()}${typeof said?.message === "string" ? `: ${withoutSecrets(said.message, env).slice(0, 300)}` : "."}`
          )
    },
  }
}
