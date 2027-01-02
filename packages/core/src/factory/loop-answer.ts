/** A report with an answer in the form of its ticket: the rows of the answer and the next row of the ticket, in one go. */
import { rowsOfAnswer } from "./answers"
import type { BookSettings } from "./book"
import type { Draft, LedgerRow } from "./ledger"
import { reportTicket, ticketsIn } from "./loop"
import type { LoopView, Report, Step } from "./loop"

export interface Reported {
  /** The rows of the answer, and the ticket last. All of them or none. */
  steps: Step[]
  /** What the worker should know, such as why its answer did not fit. */
  says: string[]
}

/**
 * What a report comes to, or why it is not taken. An answer that does not fit is no reason to refuse the report: it
 * counts as a failure of the ticket, with what was wrong as its error, so that a worker that cannot do it ends.
 */
export function answerTicket(
  view: LoopView,
  who: { id: string; holder: string },
  report: Report & { answer?: unknown },
  judge: BookSettings,
  now: number
): Reported | string {
  const plain = (said: Report, says: string[] = []): Reported | string => {
    const draft = reportTicket(view, who, said, judge, now)
    return typeof draft === "string"
      ? draft
      : { steps: [{ draft, links: [] }], says }
  }
  const { answer, ...said } = report
  const ticket = ticketsIn(view.rows).find(({ id }) => id === who.id)
  if (
    answer === undefined ||
    said.how !== "done" ||
    // It is somebody else's by now: `reportTicket` says so.
    ticket?.body.lease?.holder !== who.holder
  )
    return plain(said)

  const made = rowsOfAnswer(answer, {
    ...{ ticket, rows: view.rows, judge, by: who.holder },
  })
  if (typeof made === "string") {
    const problem = `The answer does not fit. ${made}`
    return plain({ ...said, how: "failed", error: problem }, [problem])
  }
  const ids = made.drafts.map(({ id }) => id)
  const draft = reportTicket(
    { ...view, rows: rowsAfter(view.rows, made.drafts, now) },
    who,
    { ...said, made: [...(said.made ?? []), ...ids] },
    judge,
    now,
    true
  )
  if (typeof draft === "string") return draft
  return {
    steps: [
      ...made.drafts.map((one) => ({
        draft: one,
        links: [
          ...made.links.filter(({ from }) => from === one.id),
          { from: one.id, to: who.id, how: "came_from" } as const,
        ],
      })),
      { draft, links: [] },
    ],
    says: made.says,
  }
}

/** The newest row of everything as it will be. The chain is made when it is written. */
function rowsAfter(
  rows: readonly LedgerRow[],
  drafts: readonly Draft[],
  ts: number
): LedgerRow[] {
  const isNew = new Set(drafts.map(({ id }) => id))
  return [
    ...rows.filter(({ id }) => !isNew.has(id)),
    ...drafts.map((draft): LedgerRow => ({
      ...draft,
      ...{ place: Infinity, ts, prevHash: "", hash: "" },
    })),
  ]
}
