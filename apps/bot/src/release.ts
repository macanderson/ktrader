/**
 * The server's word about its versions of the bot, in the document that the Bot page
 * reads. `ktrader-bot releases` runs this in a container of its own, next to the bot's:
 *
 * - `look` takes what the server found as JSON, writes it down, and prints what the
 *   owner asked for: nothing, `move <commit> <id>` or `finish <commit> <id>`.
 * - `finish <id>` is for a version that trades now. It puts the strategies on duty that
 *   the owner picked, and says that the move is done.
 * - `fail <id> <why>` says that the old version goes on.
 */
import process from "node:process"
import { text } from "node:stream/consumers"

import {
  afterLook,
  afterMove,
  isReleaseNews,
  type ReleaseFacts,
  type ReleaseStep,
  type StrategyPicks,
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
  openDocuments,
  readBotRelease,
} from "@ktrader/db"

import { reasonOf } from "./log"

/** What the server's script knows. It cannot say which strategies this version has. */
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
      { ...facts, own: { commit: own, strategies } },
      now
    )
    steps.push(step)
    return isReleaseNews(saved, release) ? release : null
  })
  // The last try is the one that was saved.
  return steps.at(-1) ?? null
}

/** Puts the picked strategies on duty. Answers with what did not work, for the owner. */
async function assignPicks(
  store: DocumentStore,
  picks: StrategyPicks,
  now: number
): Promise<string | null> {
  const viewer = await getViewer()
  const problems: string[] = []
  for (const side of ["paper", "real"] as const) {
    const id = picks[side]
    if (id === null) continue
    const version = findVersion(id)
    const name = version ? versionName(version) : id
    try {
      if (!version) throw new Error("This version does not know it.")
      await assignRule(store, { ...viewer, side }, now, version.rule)
    } catch (error) {
      process.stderr.write(`${name}: ${reasonOf(error)}\n`)
      problems.push(
        `"${name}" could not be assigned to the bot ${side === "real" ? "with real money" : "on paper"}. Assign it on the Strategies page.`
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
  const problem = await assignPicks(store, move.strategies, now)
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

async function run([command, id = "", why = ""]: string[]): Promise<void> {
  const store = openDocuments(process.env)
  if (store.kind === "memory")
    throw new Error("BLOB_READ_WRITE_TOKEN is not set.")
  switch (command) {
    case "look": {
      const facts = JSON.parse(await text(process.stdin)) as ServerFacts
      const step = await look(store, facts, Date.now())
      if (step)
        process.stdout.write(
          `${step.kind} ${step.move.commit} ${step.move.id}\n`
        )
      return
    }
    case "finish":
      return finish(store, id, Date.now())
    case "fail":
      return fail(store, id, why, Date.now())
    default:
      throw new Error("Say what to do: look, finish or fail.")
  }
}

if (process.argv[1] === import.meta.filename)
  await run(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(
      `The versions could not be written down: ${reasonOf(error)}\n`
    )
    process.exitCode = 1
  })
