/**
 * One run of the shepherd's job. A timer starts it every quarter of an hour, and most runs
 * find nothing to wake it for (`dueWake`). The timer only wakes the agent: each change is an
 * act of the agent's own, through a capability that writes it down first
 * (`../capabilities/invoke.ts`).
 *
 * What it knew is stored before a model is asked, and the report before its reasons count as
 * over. So a run that is cut off loses neither, and a later one tries again.
 */
import { getViewer } from "@ktrader/db"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { takeLease } from "@ktrader/live/jobs/lease"
import {
  abortAt,
  type JobReport,
  type JobTools,
  reportOf,
} from "@ktrader/live/jobs/report"

import type { Asker } from "../capabilities/invoke"
import { openTools, type Tools } from "../capabilities/tools"

import { readAlarms } from "./alarms"
import { readBrief } from "./brief"
import { shepherdSwitch } from "./settings"
import {
  readShepherdState,
  saveShepherdState,
  saveWake,
  type ShepherdWake,
} from "./store"
import { think, type Think } from "./turn"
import { begun, type DueWake, dueWake, ended, type ShepherdState } from "./wake"

/** What the last writes of a wake have, once the model has stopped. */
const LAST_WRITES_MS = 30_000
/** How long before that the model is told to write its report. One long answer fits in. */
const REPORT_MS = 120_000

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
    tries: number
    costUsd: number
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
    return done(
      power.problem === null
        ? {
            left: "The shepherd is switched off. To switch it on, set SHEPHERD_WAKE_LIMIT_USD to the dollars that one wake may cost, and deploy again.",
          }
        : { failed: power.problem }
    )
  // Without storage every run would be the first one of the day.
  if (store.kind === "memory") return done({})
  const lease = await takeLease(store, "shepherd", startedTs, deadline)
  if (!lease) return done({ left: "Another run is awake." })
  try {
    const state = await readShepherdState(store, viewer)
    const due = dueWake(state, await readAlarms(store), clock.now())
    // The checks go on naming this job until a wake ends well.
    if (!due) return done({ failed: state.problem })
    const { id, why, tries, costUsd, problem } = await wakeUp(due, state, {
      ...{ job, store, viewer, tools },
      think: parts.think,
      limitUsd: power.limitUsd,
    })
    return done({
      did: {
        wake: {
          id,
          day: why.day,
          alarms: why.alarms.map((alarm) => alarm.id),
          tries,
          costUsd,
        },
      },
      failed: problem,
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
  const open = begun(state, due, { wake: id, now })
  await saveShepherdState(store, viewer, open)

  const asker: Asker = { viewer, tools, via: "shepherd", conversation: id }
  const wake: ShepherdWake = {
    id,
    startedTs: now,
    endedTs: null,
    ...due,
    brief: await readBrief(asker, clock),
    asked: [],
    report: null,
    problem: null,
    costUsd: 0,
    models: [],
  }
  await saveWake(store, viewer, wake)

  const last = deadline - LAST_WRITES_MS
  const stop = abortAt(clock, last, signal)
  const { problem, ...rest } = await think(wake, asker, {
    limitUsd,
    reportFromTs: last - REPORT_MS,
    signal: stop.signal,
  })
  stop.cancel()

  const over: ShepherdWake = {
    ...wake,
    ...rest,
    problem: problem?.text ?? null,
    endedTs: clock.now(),
  }
  await saveWake(store, viewer, over)
  await saveShepherdState(store, viewer, ended(open, problem, clock.now()))
  return over
}
