/**
 * What the shepherd (`../shepherd/job.ts`) did in its last wakes: `shepherd_read`, and
 * `newestWakes` for the page (`app/(app)/shepherd`), so that both say the same.
 */
import { type Approval, stateAt } from "@ktrader/capabilities/approval"
import type { CapabilityName } from "@ktrader/capabilities/registry"
import type { Viewer } from "@ktrader/db"

import { shepherdSwitch } from "../shepherd/settings"
import {
  readShepherdState,
  readWake,
  readWakes,
  type ShepherdWake,
} from "../shepherd/store"
import { CUT_OFF, nextDayTs } from "../shepherd/wake"
import { logError } from "../log"

import { no, type Reader, yes } from "./handler"
import { at } from "./plain"
import { callsForAgent, changesForAgent } from "./sealed-changes"
import { canBeSealed, SEALED_TEXT } from "./sealed-experiments"
import { changesBetween } from "./store"
import type { Tools } from "./tools"

/** A run of its job is over by then. A wake that has no end yet was cut off. */
const OVER_AFTER_MS = 15 * 60_000

/** What it takes to read them. `Context` of the capabilities has it. */
export interface WakesContext {
  viewer: Viewer
  tools: Pick<Tools, "store" | "now" | "env">
}

/** What these wakes changed, and what is wrong when nobody can tell: the reports are told all the same. */
interface Changed {
  changes: Approval[] | null
  changesProblem: string | null
}

/** What of the log of changes the reader gets (`changesForAgent`). The owner's page gets all of it. */
type Shown = (changes: Approval[]) => Promise<Approval[]>

/** The log of changes has a wake's id as the conversation. */
async function changesOf(
  wakes: readonly ShepherdWake[],
  { tools, viewer }: WakesContext,
  shown: Shown
): Promise<Changed> {
  if (wakes.length === 0) return { changes: [], changesProblem: null }
  const starts = wakes.map(({ startedTs }) => startedTs)
  try {
    const changes = await changesBetween(
      tools.store,
      viewer,
      Math.min(...starts),
      Math.max(...starts) + OVER_AFTER_MS
    )
    return { changes: await shown(changes), changesProblem: null }
  } catch (error) {
    logError("reading what the shepherd changed", error)
    return {
      changes: null,
      changesProblem:
        "The log of changes cannot be read, so nobody can tell what these wakes changed. The log of the app says why.",
    }
  }
}

export type PlainWake = ReturnType<typeof plainWake>
const plainWake = (
  name: string,
  wake: ShepherdWake,
  changes: readonly Approval[] | null,
  now: number
) => ({
  wake: name,
  started: at(wake.startedTs),
  ended: at(wake.endedTs),
  day: wake.why.day,
  alarms: wake.why.alarms.map(({ ts, title, text }) => ({
    time: at(ts),
    title,
    text,
  })),
  // A ticket of the factory is research as well.
  research: wake.why.research !== undefined || wake.why.ticket !== undefined,
  ticket: wake.why.ticket?.id,
  tries: wake.tries,
  report: wake.report,
  problem:
    wake.endedTs === null && now - wake.startedTs > OVER_AFTER_MS
      ? CUT_OFF
      : (wake.problem?.text ?? null),
  changes:
    changes
      ?.filter(({ conversation }) => conversation === wake.id)
      .map((one) => ({
        time: at(one.askedTs),
        capability: one.capability,
        summary: one.summary,
        state: stateAt(one, now),
        outcome: one.outcome,
      })) ?? null,
  questions: wake.asked.length,
  costDollars: inWholeCents(wake.costUsd),
  countedDollars: inWholeCents(wake.countedUsd),
  models: wake.models,
})

const inWholeCents = (usd: number | null): number | null =>
  usd === null ? null : Math.round(usd * 100) / 100

/** Whether it is on, when it wakes next, and its newest `most` wakes, or those before `before`. */
export async function newestWakes(
  { most, before }: { most: number; before: string | null },
  context: WakesContext,
  shown: Shown = (changes) => Promise.resolve(changes)
) {
  const { tools, viewer } = context
  const { store } = tools
  const now = tools.now()
  const [state, { wakes, older }] = await Promise.all([
    readShepherdState(store, viewer),
    readWakes(store, viewer, { before, most }),
  ])
  const { changes, changesProblem } = await changesOf(
    wakes.flatMap(({ wake }) => (wake ? [wake] : [])),
    context,
    shown
  )
  const power = shepherdSwitch(tools.env)
  return {
    isOn: power.isOn,
    whyOff: power.isOn ? null : power.why,
    mayCostDollarsAWake: power.isOn ? power.limitUsd : null,
    researchEveryHours: power.isOn ? power.researchEveryHours : null,
    takesTickets: power.isOn ? power.takesTickets : undefined,
    nextDayWakes: at(nextDayTs(now)),
    problem: state.problem,
    changesProblem,
    older,
    wakes: wakes.map(({ name, wake }) =>
      wake
        ? plainWake(name, wake, changes, now)
        : { wake: name, problem: "This wake cannot be read." }
    ),
  }
}

/** These answers tell of the log of changes, and a brief keeps them as they were, results from the sealed weeks too. */
const TELLS_OF_CHANGES: ReadonlySet<string> = new Set<CapabilityName>([
  "approvals_list",
  "shepherd_read",
])
const briefForAgent = (brief: ShepherdWake["brief"]): ShepherdWake["brief"] =>
  canBeSealed("agent")
    ? brief.map((part) =>
        TELLS_OF_CHANGES.has(part.capability)
          ? {
              ...part,
              text: `${SEALED_TEXT} This answer can hold results from them. Ask ${part.capability} for what it says now.`,
            }
          : part
      )
    : brief

export const readShepherd: Reader<"shepherd_read"> = async (
  { most, before, wake: name },
  context
) => {
  const { tools, viewer } = context
  const { store } = tools
  const now = tools.now()
  const shown: Shown = (changes) => changesForAgent(changes, context)
  if (name !== null) {
    const wake = await readWake(store, viewer, name)
    if (wake === null)
      return no(
        404,
        "no_wake",
        'There is no such wake, or it cannot be read. Take "wake" from the list, as it is.'
      )
    const { changes, changesProblem } = await changesOf([wake], context, shown)
    return yes({
      ...plainWake(name, wake, changes, now),
      changesProblem,
      asked: await callsForAgent(wake.asked, context),
      brief: briefForAgent(wake.brief),
    })
  }
  return yes(await newestWakes({ most, before }, context, shown))
}
