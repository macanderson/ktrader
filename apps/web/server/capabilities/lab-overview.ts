/**
 * The state of the research at a glance: `lab_overview` for an agent, and the Results page of
 * the Lab (`/lab`) for the owner. Both read with `overviewOf`, so they tell the same but for
 * what the seal keeps from an agent. `labOverview` in `@ktrader/core/lab-overview` says what is
 * in each group and in which order.
 */
import {
  type LabOpen,
  labOverview,
  type LabOverview,
  type LabResult,
  type OverviewAsked,
} from "@ktrader/core/lab-overview"
import { listLabRecords, NO_EXPERIMENT_REGISTRY } from "@ktrader/db"

import type { Answer } from "../http"
import {
  clipped,
  firstLine,
  NO_REGISTRY,
  registryDb,
  type RegistryContext,
} from "./experiments-read"
import { type Reader, yes } from "./handler"
import { at } from "./plain"
import { partsShownTo } from "./sealed-experiments"

export async function overviewOf(
  asked: OverviewAsked,
  context: RegistryContext
): Promise<Answer<LabOverview>> {
  const db = await registryDb(context)
  if (!db.ok) return db
  const records = await listLabRecords(db.value, context.viewer)
  if (records === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
  // Before anything is counted or put in order, so that neither can tell what is withheld.
  const rows = records.map(({ experiment, judge, nextStep }) => {
    const shown = partsShownTo(context.caller, {
      experiment,
      readings: judge === null ? [] : [judge],
      steps: nextStep === null ? [] : [nextStep],
    })
    return {
      experiment: shown.experiment,
      judge: shown.readings[0] ?? null,
      nextStep: shown.steps[0] ?? null,
      isWithheld: shown.withheld.length > 0,
    }
  })
  return yes(labOverview(rows, asked))
}

/** The most letters of a title and of any other text in a line. The id leads to the whole. */
const TITLE = 90
const FINDING = 100
const TEXT = 60

/** What nobody wrote down is left out of a line: an agent pays for every word. */
const told = (line: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(line).filter(
      ([, value]) => value !== null && value !== false
    )
  )

const resultLine = (one: LabResult) =>
  told({
    id: one.id,
    title: clipped(one.title, TITLE),
    subject: one.subject,
    verdict: one.isWithheld ? "not shown to an agent" : one.verdict,
    finding: one.finding && clipped(one.finding, FINDING),
    percentADay: one.percentADay,
    luckAlone: one.luckShare ?? clippedLine(one.luck),
    versionsTried: one.versionsTried,
    days: one.days,
    evidence: one.evidence,
    seenOnly: one.isSeen,
    followed:
      one.followed &&
      clipped(
        [one.followed.kind, one.followed.what].filter(Boolean).join(": "),
        TEXT
      ),
    day: at(one.ts)?.slice(0, 10),
  })

const openLine = ({ id, title, subject, state, until, waitsFor }: LabOpen) =>
  told({
    id,
    title: clipped(title, TITLE),
    subject,
    state,
    ...(until && {
      [(until.isOver ? WAS_DUE : UNTIL)[until.what]]: until.day,
    }),
    waitsFor: clippedLine(waitsFor),
  })

/** What the day of an open experiment is called for an agent. */
const UNTIL = {
  start: "notBefore",
  step: "nextStepNotBefore",
  data: "dataUntil",
} as const
/** The same for a day that has passed. */
const WAS_DUE = {
  ...UNTIL,
  step: "overdueNextStepWasDue",
  data: "overdueDataEnded",
} as const

const clippedLine = (text: string | null): string | null => {
  const line = firstLine(text)
  return line === null ? null : clipped(line, TEXT)
}

/** What to call after each group. The ids are in its lines. */
export const NEXT = {
  heldUpAndUnused:
    'experiment_read {"id":"<id>"}, then candidate_write for a rule that new days can judge, or strategy_version_add with "experimentId":"<id>" for one to trade. To ask the same on new days: experiment_register with a new id and "followsId":"<id>". For one that is in use already, write it down: experiment_record_result {"id":"<id>","status":"done","followed":{"kind":"candidate","what":"<its id>"}}, or the kind version or change. More of them: lab_overview {"most":50}',
  open: 'experiment_read {"id":"<id>"}, then by its state. ready: experiment_run_start {"id":"<id>","program":"notes/..."}. running: experiment_reading_add for each number, with "kind":"judge" for the one that decides. decide: experiment_record_result {"id":"<id>","status":"done"}. Leave "owner" to the owner: you would be refused. All of them: experiments_list {"status":"running"} and {"status":"planned"}',
  newest:
    'experiment_read {"id":"<id>"}. All of them: experiments_list {"status":"done"}',
  subjects:
    'experiments_list {"subject":"<subject>"} before you ask something new about one',
} as const

/** The overview in few words, for a model. */
export const plainOverview = ({
  counts,
  lines,
  unused,
  open,
  newest,
  subjects,
}: LabOverview) => ({
  questions: { ...counts, linesOfOldStudies: lines },
  heldUpAndUnused: {
    all: unused.all,
    next: NEXT.heldUpAndUnused,
    experiments: unused.first.map(resultLine),
  },
  open: {
    all: open.all,
    next: NEXT.open,
    experiments: open.first.map(openLine),
  },
  newest: {
    all: newest.all,
    next: NEXT.newest,
    experiments: newest.first.map(resultLine),
  },
  subjects: {
    all: subjects.all,
    next: NEXT.subjects,
    subjects: subjects.first.map(({ subject, ...of }) => ({
      subject,
      ...Object.fromEntries(Object.entries(of).filter(([, n]) => n > 0)),
    })),
  },
})

export const readOverview: Reader<"lab_overview"> = async (
  { most },
  { viewer, tools }
) => {
  const answer = await overviewOf(
    { most, now: tools.now() },
    { viewer, tools, caller: "agent" }
  )
  return answer.ok ? yes(plainOverview(answer.value)) : answer
}
