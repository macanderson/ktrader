/**
 * What the Study workflow of the private data repository asks of a program before it runs, so
 * that a start which it would refuse is refused here, before an experiment is set to running.
 *
 * It follows `.github/checks/registry.mjs` and `research.mjs` there (`planOf`, `idsOf`,
 * `registryProblem`, `studyOf`, `sectionOf`), rule by rule. It is stricter in one point: what
 * the workflow takes for no study runs there without an experiment, and does not start here.
 */

/** The folder of a study: every one under notes/, and every one inside edge, universe and platform. */
const STUDY = /^notes\/(?:(?:edge|universe|platform)\/(?:[^/]+\/)?|[^/]+\/)?/
/** Folders with rules of their own, and folders of tools. */
const NO_STUDY =
  /^notes\/(exam|january-test|specs|shepherd|speed|program|live)\//
const SURVEY_TOOL =
  /^notes\/universe\/(dollars|late|load|probe_live_data|reach2|starts|store|summary|table)\.py$/

/**
 * Where the plan of a program can lie, the nearest folder first, and no higher than the folder
 * of its study: for `notes/edge/a/b/run.py` they are in `b` and `a`. None for what is no study.
 */
export function plansAbove(program: string): string[] {
  const study = STUDY.exec(program)?.[0]
  if (!study || NO_STUDY.test(program) || SURVEY_TOOL.test(program)) return []
  const folders = program.split("/").slice(0, -1)
  return folders
    .map((_, above) => folders.slice(0, folders.length - above).join("/"))
    .filter((folder) => `${folder}/`.startsWith(study))
    .map((folder) => `${folder}/PLAN.md`)
}

/** What counts as an empty section. */
const SAYS_NOTHING = /^(_no response_|tbd|todo|n\/a|-|\.\.\.)?$/i

/** What stands under the heading "Hypothesis" of a plan. Null without one, and when nothing does: the workflow then looks in the folder above. */
export function hypothesisOf(plan: string): string | null {
  const lines = plan
    .replaceAll("\r", "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
  let isCode = false
  let level = 0
  let found: string | null = null
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) isCode = !isCode
    const heading = isCode ? null : /^(#{1,6})\s+(.*?)\s*#*$/.exec(line)
    const depth = heading?.[1]?.length ?? 0
    if (heading && found !== null && depth <= level) break
    if (heading && found === null && /hypothes/i.test(heading[2] ?? "")) {
      level = depth
      found = ""
    } else if (found !== null) found += `${line}\n`
  }
  const text = found?.trim() ?? ""
  return SAYS_NOTHING.test(text) ? null : text
}

/** The words alone: a plan may set them in bold or break the line. */
const wordsOf = (text: string): string =>
  text
    .replace(/[*_`>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()

/** Whether the section of a plan holds the hypothesis of the registry, word for word. */
export const holdsHypothesis = (section: string, hypothesis: string): boolean =>
  wordsOf(section).includes(wordsOf(hypothesis))

const NAMES_EXPERIMENT =
  /^(?:[-*\s]*experiments?(?::\**|\**:)|#+\s+plan of\s)(.+)$/gim

/** The ids in backticks on the lines "Experiment: `its-id`" and in the headings "Plan of `its-id`". */
export const experimentsOf = (plan: string): string[] => [
  ...new Set(
    [...plan.matchAll(NAMES_EXPERIMENT)].flatMap(([, rest = ""]) =>
      [...rest.matchAll(/`([a-z0-9]+(?:-[a-z0-9]+)*)`/g)].flatMap(
        ([, id]) => id ?? []
      )
    )
  ),
]
