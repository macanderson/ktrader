/**
 * Who works for the factory. A worker is whatever asks for a ticket (`factory_take`) and gives back its form
 * (`factory_report`), so all kinds have one way in and the loop sends nothing to anybody. What differs is what each can do.
 */
import type { TicketBody, TicketJob } from "./ledger"
import { TICKET_JOBS } from "./ledger"
import { engineNamed } from "./engines"

export interface WorkerCan {
  jobs: readonly TicketJob[]
  hasModel: boolean
}

export const WORKER_KINDS = ["session", "shepherd", "stella", "lab"] as const
export type WorkerKind = (typeof WORKER_KINDS)[number]

export const WORKERS: Record<WorkerKind, WorkerCan> = {
  /** A coding session in the cloud or at a desk. */
  session: { jobs: TICKET_JOBS, hasModel: true },
  /** It has no checkout, so it writes no code. */
  shepherd: { jobs: ["critique", "learn", "ideas"], hasModel: true },
  stella: { jobs: TICKET_JOBS, hasModel: true },
  /** A program without a model. */
  lab: { jobs: ["judge", "test", "ideas"], hasModel: false },
}

/** One that asked lately: see `LOOP.thereMs`. */
export interface Present extends WorkerCan {
  name: string
  kind: WorkerKind
}

/** Whether a ticket needs a model. Tests and the judge are run by code, and so are some engines. */
export const needsModel = ({
  job,
  engine,
}: Pick<TicketBody, "job" | "engine">): boolean =>
  job === "ideas"
    ? (engineNamed(engine)?.needsModel ?? true)
    : job !== "test" && job !== "judge"

/** Whether it can do this ticket. An engine without a model is for a worker without one: a model would not be chance. */
export const canDo = (
  { jobs, hasModel }: WorkerCan,
  ticket: Pick<TicketBody, "job" | "engine">
): boolean =>
  jobs.includes(ticket.job) &&
  (ticket.job === "ideas"
    ? hasModel === needsModel(ticket)
    : hasModel || !needsModel(ticket))
