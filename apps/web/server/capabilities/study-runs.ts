/**
 * Starts the Study workflow of the private data repository over GitHub's API. It needs
 * `LAB_GITHUB_TOKEN`, a token that may start workflows there and nothing else ("Actions: read
 * and write" on that one repository). The token goes to GitHub alone: no answer, error or
 * line of the log here holds it.
 *
 * The workflow finds the experiment by itself, in the PLAN.md above the program. It refuses an
 * input that it does not know, so `INPUTS` has to fit the head of `study.yml` there.
 */
import { withoutSecrets } from "../secrets"

export const STUDY_REPOSITORY = "macanderson/ktrader-data"
export const STUDY_PAGE = `https://github.com/${STUDY_REPOSITORY}/actions/workflows/study.yml`
const DISPATCH = `https://api.github.com/repos/${STUDY_REPOSITORY}/actions/workflows/study.yml/dispatches`

const ANSWER_MS = 20_000

const INPUTS = ["program", "commit", "arguments", "data"] as const
export interface StudyAsked {
  program: string
  commit?: string | undefined
  arguments?: string | undefined
  data?: string | undefined
}

export type StudyStarted =
  /** `url` is the page of the run. Null when GitHub did not name it. */
  | { started: true; url: string | null }
  | { started: false; status: number; problem: string }

export type StudyStarter = (asked: StudyAsked) => Promise<StudyStarted>

/** What starts a study on this deployment. Null without a token. */
export function studyStarter(
  env: Readonly<Record<string, string | undefined>>,
  send: typeof fetch = fetch
): StudyStarter | null {
  const token = env.LAB_GITHUB_TOKEN?.trim()
  if (!token) return null
  return async (asked) => {
    const answer = await send(DISPATCH, {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      // The workflow has to be the one of main: a run of another one counts as seen, not as proof.
      body: JSON.stringify({
        ref: "main",
        inputs: Object.fromEntries(
          INPUTS.flatMap((name) => (asked[name] ? [[name, asked[name]]] : []))
        ),
      }),
      signal: AbortSignal.timeout(ANSWER_MS),
      redirect: "error",
    }).catch(() => null)
    if (answer === null)
      return {
        started: false,
        status: 502,
        problem: `GitHub did not answer, so the study may or may not run. Look at ${STUDY_PAGE} before you start it again.`,
      }
    const said = (await answer.json().catch(() => null)) as {
      html_url?: unknown
      message?: unknown
    } | null
    if (answer.ok)
      return {
        started: true,
        url: typeof said?.html_url === "string" ? said.html_url : null,
      }
    return {
      started: false,
      status: 502,
      problem: [401, 403, 404].includes(answer.status)
        ? `GitHub refused LAB_GITHUB_TOKEN with ${answer.status.toString()}, so no study was started. The token needs "Actions: read and write" on ${STUDY_REPOSITORY}, and may have run out.`
        : `GitHub refused to start the study with ${answer.status.toString()}${typeof said?.message === "string" ? `: ${withoutSecrets(said.message, env).slice(0, 300)}` : "."}`,
    }
  }
}
