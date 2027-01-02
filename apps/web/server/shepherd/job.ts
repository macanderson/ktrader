/**
 * One run of the shepherd's job. A timer starts it every quarter of an hour, and most runs
 * find nothing to wake it for (`dueWake`). The timer only wakes the agent: each change is an
 * act of the agent's own, through a capability that writes it down first
 * (`../capabilities/invoke.ts`).
 *
 * What it knew is stored before a model is asked, and its end in one write (`readShepherdState`),
 * which is made again when it fails. A run that is cut off is tried again by a later one.
 */
import { getViewer } from "@ktrader/db"
import type { DocumentStore, Viewer } from "@ktrader/db"
import type { Clock } from "@ktrader/live/clock"
import { takeLease } from "@ktrader/live/jobs/lease"
import {
  abortAt,
  type JobReport,
  type JobTools,
  reportOf,
  sleep,
} from "@ktrader/live/jobs/report"

import { agentSettings } from "../agent/settings"
import type { Asker } from "../capabilities/invoke"
import { openTools, type Tools } from "../capabilities/tools"
import { logError } from "../log"

import { readAlarms } from "./alarms"
import { readBrief } from "./brief"
import { shepherdSwitch } from "./settings"
import {
  readShepherdState,
  saveShepherdState,
  saveWake,
  type ShepherdWake,
} from "./store"
import { ticketFor } from "./ticket"
import { think, type Think } from "./turn"
import { begun, type DueWake, dueWake, type ShepherdState } from "./wake"

/** The model has stopped this long before the function ends, so that the end of the wake can be stored. */
const LAST_WRITE_MS = 30_000
/** The longest that the store takes for one write (`blobStore`), and the answer of the job after it. */
const ONE_WRITE_MS = 12_000
/** The report is due this long before the model is stopped. An answer that is under way then fits in, and the report. */
const REPORT_MS = 240_000

export interface ShepherdParts {
  viewer(): Promise<Viewer>
  tools(viewer: Viewer): Tools
  think: Think
}
const DEPLOYED: ShepherdParts = { viewer: getViewer, tools: openTools, think }

export interface ShepherdDid {
  /** Null when nothing woke it. */
  wake: {
    id: string
    day: string | null
    alarms: string[]
    research: string | null
    /** The ticket of the factory that it was for. */
    ticket: string | null
    tries: number
    /** As in `ShepherdWake`. */
    costUsd: number | null
    countedUsd: number | null
  } | null
}

export async function runShepherd(
  job: JobTools,
  parts: ShepherdParts = DEPLOYED
): Promise<JobReport<ShepherdDid>> {
  const { store, clock, deadline } = job
  const startedTs = clock.now()
  const done = (rest: {
    did?: ShepherdDid
    left?: string
    failed?: string | null
  }): JobReport<ShepherdDid> =>
    reportOf("shepherd", job, startedTs, {
      did: { wake: null },
      left: null,
      ...rest,
    })

  const viewer = await parts.viewer()
  const tools = parts.tools(viewer)
  const power = shepherdSwitch(tools.env)
  if (!power.isOn)
    return done(power.isMistake ? { failed: power.why } : { left: power.why })
  // Without storage every run would be the first one of the day.
  if (store.kind === "memory") return done({})
  // Before a wake begins: one that cannot reach a model would use up a try, and after the last
  // of them the day would be over, although the settings are there an hour later.
  const settings = agentSettings(tools.env)
  if (!settings.ok) return done({ failed: settings.problem })
  const lease = await takeLease(store, "shepherd", startedTs, deadline)
  if (!lease) return done({ left: "Another run is awake." })
  try {
    const state = await readShepherdState(store, viewer)
    const due = dueWake(
      state,
      await readAlarms(store, clock.now()),
      clock.now(),
      power.researchEveryHours,
      power.takesTickets ? await ticketFor(tools, state) : null
    )
    // The checks go on naming this job until a wake ends well.
    if (!due)
      return done({
        failed:
          state.problem === null
            ? null
            : `Nothing wakes the shepherd now. Its last wake did not end well: ${state.problem}`,
      })
    const { id, why, tries, costUsd, countedUsd, problem } = await wakeUp(
      due,
      state,
      {
        ...{ job, store, viewer, tools },
        think: parts.think,
        limitUsd: power.limitUsd,
      }
    )
    return done({
      did: {
        wake: {
          id,
          day: why.day,
          alarms: why.alarms.map((alarm) => alarm.id),
          research: why.research ?? null,
          ticket: why.ticket?.id ?? null,
          ...{ tries, costUsd, countedUsd },
        },
      },
      failed: problem?.text ?? null,
    })
  } finally {
    await lease.release()
  }
}

async function wakeUp(
  due: DueWake,
  state: ShepherdState,
  {
    job: { clock, deadline, signal },
    store,
    viewer,
    tools,
    think,
    limitUsd,
  }: {
    job: JobTools
    store: DocumentStore
    viewer: Viewer
    tools: Tools
    think: Think
    limitUsd: number
  }
): Promise<ShepherdWake> {
  const now = clock.now()
  const id = tools.newId()
  await saveShepherdState(store, viewer, begun(state, due, { wake: id, now }))

  const asker: Asker = { viewer, tools, via: "shepherd", conversation: id }
  const wake: ShepherdWake = {
    id,
    startedTs: now,
    endedTs: null,
    ...due,
    // What is known already would spoil a ticket for new ideas or a critique.
    brief: due.why.ticket ? [] : await readBrief(asker, clock),
    asked: [],
    report: null,
    problem: null,
    costUsd: null,
    countedUsd: null,
    models: [],
  }
  await saveWake(store, viewer, wake)

  const last = deadline - LAST_WRITE_MS
  const stop = abortAt(clock, last, signal)
  const thought = await think(wake, asker, {
    limitUsd,
    clock,
    reportFromTs: last - REPORT_MS,
    signal: stop.signal,
  }).finally(stop.cancel)

  const over: ShepherdWake = { ...wake, ...thought, endedTs: clock.now() }
  await insist(clock, deadline - ONE_WRITE_MS, () =>
    saveWake(store, viewer, over)
  )
  return over
}

/** Makes a write again until it works, after longer and longer waits. None begins after `lastTs`. */
async function insist(
  clock: Clock,
  lastTs: number,
  write: () => Promise<void>
): Promise<void> {
  for (let waitMs = 1_000; ; waitMs *= 2)
    try {
      return await write()
    } catch (error) {
      if (clock.now() + waitMs > lastTs) throw error
      logError("saving the end of a wake, which is tried again", error)
      await sleep(clock, waitMs)
    }
}
