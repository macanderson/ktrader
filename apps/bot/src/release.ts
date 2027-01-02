/**
 * The server's word about its versions of the bot, in the document that the Bot page
 * reads. `ktrader-bot releases` runs this in a container of its own, next to the bot's:
 *
 * - `look` takes what the server found as JSON, writes it down, and prints what the
 *   owner asked for: nothing, `move <commit> <id>` or `finish <commit> <id>`. The version
 *   of the private package, when the move is to one that has it, is on a second line, which
 *   a script from before packages does not read.
 * - `finish <id>` is for a version that trades now. It puts the strategies on duty that
 *   the owner picked, unless the bot has other ones since, and says that the move is done.
 * - `fail <id> <why>` says that the old version goes on.
 * - `trades <since>` waits until both bots trade in a process that started at `since` or
 *   later. It ends with 3 when they do not, and with 1 when nobody can tell.
 */
import process from "node:process"
import { text } from "node:stream/consumers"
import { setTimeout as sleep } from "node:timers/promises"

import { planFor } from "@ktrader/core"
import { assignStep } from "@ktrader/core/plan-key"
import {
  afterLook,
  afterMove,
  type BotMove,
  isReleaseNews,
  LATE_SETTINGS,
  type ReleaseFacts,
  type ReleaseStep,
} from "@ktrader/core/release"
import {
  findVersion,
  STRATEGY_VERSIONS,
  versionName,
} from "@ktrader/core/strategy/catalog"
import {
  assignRule,
  changeBotRelease,
  type DocumentStore,
  getViewer,
  readBotRelease,
  readBotState,
  readBotStatus,
} from "@ktrader/db"

import { openLastingDocuments } from "./lasting-documents"
import { reasonOf } from "./log"

/** What the server's script knows. It cannot say which strategies and settings this version knows. */
export type ServerFacts = Omit<ReleaseFacts, "own"> & { own: string }

/** Writes down what the server found. Answers with what it has to do now. */
export async function look(
  store: DocumentStore,
  { own, ...facts }: ServerFacts,
  now: number
): Promise<ReleaseStep | null> {
  const strategies = STRATEGY_VERSIONS.map(({ id }) => id)
  const steps: (ReleaseStep | null)[] = []
  await changeBotRelease(store, await getViewer(), (saved) => {
    const { release, step } = afterLook(
      saved,
      {
        ...facts,
        own: { commit: own, strategies, settings: [...LATE_SETTINGS] },
      },
      now
    )
    steps.push(step)
    return isReleaseNews(saved, release) ? release : null
  })
  // The last try is the one that was saved.
  return steps.at(-1) ?? null
}

/** What `look` prints for `ktrader-bot.sh`. */
export const stepLines = ({ kind, move }: ReleaseStep): string =>
  `${kind} ${move.commit} ${move.id}\n${move.package ? `${move.package}\n` : ""}`

/** Thrown inside an assignment that is not made, so that the bot's plan stays as it is. */
class LeftAlone extends Error {
  constructor(readonly step: "done" | "refuse") {
    super(step)
  }
}

/**
 * Puts the picked strategies on duty, each on the plan that it was picked for alone: the
 * move takes minutes, and what another device or an agent assigned since stays. Answers
 * with what was not assigned and why, for the owner.
 */
async function assignPicks(
  store: DocumentStore,
  { strategies: picks, onPlan }: Pick<BotMove, "strategies" | "onPlan">,
  now: number
): Promise<string | null> {
  const viewer = await getViewer()
  const problems: string[] = []
  for (const side of ["paper", "real"] as const) {
    const id = picks[side]
    if (id === null) continue
    const version = findVersion(id)
    const name = version ? versionName(version) : id
    const bot = `the bot ${side === "real" ? "with real money" : "on paper"}`
    try {
      if (!version) throw new Error("This version does not know it.")
      const { rule } = version
      await assignRule(store, { ...viewer, side }, now, rule, (control) => {
        const step = assignStep(onPlan?.[side], control, planFor(rule))
        if (step !== "assign") throw new LeftAlone(step)
      })
    } catch (error) {
      if (error instanceof LeftAlone) {
        if (error.step === "refuse")
          problems.push(
            `"${name}" was not assigned to ${bot}, because its strategies have changed since you asked for the move. It keeps the ones it has now. If you still want "${name}", assign it on the Strategies page.`
          )
        continue
      }
      process.stderr.write(`${name}: ${reasonOf(error)}\n`)
      problems.push(
        `"${name}" could not be assigned to ${bot}. Assign it on the Strategies page.`
      )
    }
  }
  return problems.length === 0 ? null : problems.join(" ")
}

/** Ends the move `id`: the version that the owner asked for trades. */
export async function finish(
  store: DocumentStore,
  id: string,
  now: number
): Promise<void> {
  const viewer = await getViewer()
  const move = (await readBotRelease(store, viewer))?.move
  if (move?.id !== id || move.state !== "moving") return
  const problem = await assignPicks(store, move, now)
  await changeBotRelease(store, viewer, (saved) =>
    afterMove(saved, id, { ok: true, problem }, now)
  )
}

/** Ends the move `id`: the version before goes on. */
export const fail = async (
  store: DocumentStore,
  id: string,
  problem: string,
  now: number
): Promise<void> =>
  changeBotRelease(store, await getViewer(), (saved) =>
    afterMove(saved, id, { ok: false, problem }, now)
  )

const TRY_EVERY_MS = 3_000
/** The lease of a process that died lasts 90 seconds, and one that trades renews its own every 30. */
const WATCH_MS = 3 * 60_000

interface WatchTime {
  now: () => number
  wait: (ms: number) => Promise<unknown>
}

const REAL_TIME: WatchTime = {
  now: () => Date.now(),
  wait: (ms) => sleep(ms),
}

/**
 * Whether both bots trade in a process that started at `since` or later. `unknown` when
 * the store did not answer at the end.
 *
 * Holding the lease is not enough. A process that fails at every look afterwards never
 * renews it. One that fails while it takes over takes it again and again, but it never
 * writes a status. So each of the two bots has to be seen doing both.
 */
export async function trades(
  store: DocumentStore,
  since: number,
  { now, wait }: WatchTime = REAL_TIME
): Promise<"yes" | "no" | "unknown"> {
  const viewer = await getViewer()
  const waiting = new Set(["paper", "real"] as const)
  /** The lease of each process when it was first seen. */
  const first = new Map<string, number>()
  const until = now() + WATCH_MS
  let isAnswered = true
  while (now() < until) {
    isAnswered = true
    for (const side of waiting) {
      const bot = { ...viewer, side }
      try {
        const lease = (await readBotState(store, bot)).saved?.lease
        if (!lease || lease.startedTs < since) continue
        const name = `${side} ${lease.holder}`
        const before = first.get(name)
        if (before === undefined) first.set(name, lease.leaseUntil)
        else if (
          lease.leaseUntil > before &&
          (await readBotStatus(store, bot))?.shift.holder === lease.holder
        )
          waiting.delete(side)
      } catch (error) {
        isAnswered = false
        process.stderr.write(`${side}: ${reasonOf(error)}\n`)
      }
    }
    if (waiting.size === 0) return "yes"
    await wait(TRY_EVERY_MS)
  }
  process.stderr.write(`Not seen trading: ${[...waiting].join(" and ")}.\n`)
  return isAnswered ? "no" : "unknown"
}

async function run([command = "", id = "", why = ""]: string[]): Promise<void> {
  const store = openLastingDocuments(process.env)
  switch (command) {
    case "look": {
      const facts = JSON.parse(await text(process.stdin)) as ServerFacts
      const step = await look(store, facts, Date.now())
      if (step) process.stdout.write(stepLines(step))
      return
    }
    case "finish":
      return finish(store, id, Date.now())
    case "fail":
      return fail(store, id, why, Date.now())
    case "trades":
      process.exitCode = { yes: 0, no: 3, unknown: 1 }[
        await trades(store, Number(id))
      ]
      return
    default:
      throw new Error("Say what to do: look, finish, fail or trades.")
  }
}

if (process.argv[1] === import.meta.filename)
  await run(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(
      `The versions could not be written down: ${reasonOf(error)}\n`
    )
    process.exitCode = 1
  })
