/**
 * Which experiments a study belongs to, as the Study workflow of the private data repository
 * reads it from the PLAN.md above the program (`.github/checks/registry.mjs` there, `planOf`
 * and `idsOf`). The workflow writes its run to the experiments of the plan, so a run that was
 * asked for under another id would be linked to the wrong one.
 */

/** Where a plan can lie, the nearest folder first: for `notes/a/b/run.py` they are `notes/a/b/PLAN.md` and `notes/a/PLAN.md`. */
export function plansAbove(program: string): string[] {
  const folders = program.split("/").slice(0, -1)
  return folders
    .map((_, above) => folders.slice(0, folders.length - above))
    .filter(({ length }) => length > 1)
    .map((path) => `${path.join("/")}/PLAN.md`)
}

/** The workflow passes over a plan without a hypothesis, and looks in the folder above. */
export const hasHypothesis = (plan: string): boolean =>
  /^#{1,6}\s.*hypothes/im.test(plan)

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
