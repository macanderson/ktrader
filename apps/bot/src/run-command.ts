/**
 * The owner's own hand on a run, without the web app: start, stop and status.
 * `pnpm bot:run` on the owner's computer runs it on the bot's server, inside the
 * version that trades, so it writes only what that bot reads. It makes the same
 * change of the control document as the button on the Bot page: `armBot` and
 * `stopBot`. It writes nothing on the list of commands, so an agent uses the capabilities
 * `bot_start` and `bot_stop` instead (`docs/agent.md`).
 */
import process from "node:process"

import { planProblem } from "@ktrader/core"
import { planPaceProblem } from "@ktrader/core/strategy/pace-gate"
import { hasOldLines, paperRunStart } from "@ktrader/core/go-live/paper-run"
import type { BotOwner, DocumentStore } from "@ktrader/db"
import {
  armBot,
  getViewer,
  openDocuments,
  readBotControl,
  readBotStatus,
  startPaperRun,
  stopBot,
} from "@ktrader/db"

import { reasonOf, sentence } from "./log"

export const USAGE = [
  "status                        what both bots are set to, and whether they run",
  "start paper|real [hours]      start a run with the settings as they are. Without hours it runs until you stop it. A paper run goes on",
  "stop paper|real [sell|hold]   stop it. On paper, sell or hold says what happens to what it holds",
]

/** A bot that has been silent for longer is not running: the Bot page says the same. */
const SILENT_MS = 60_000
const HOUR_MS = 3_600_000

export interface CommandResult {
  ok: boolean
  lines: string[]
}

const failed = (...lines: string[]): CommandResult => ({ ok: false, lines })

const sideName = ({ side }: BotOwner): "paper" | "real" => side ?? "paper"

async function statusLine(
  store: DocumentStore,
  owner: BotOwner,
  now: number
): Promise<string> {
  const { control, problem } = await readBotControl(store, owner)
  if (problem === "unreachable")
    return `${sideName(owner)}: the commands could not be read.`
  const status = await readBotStatus(store, owner)
  const isUp = status !== null && now - status.heartbeatTs <= SILENT_MS
  const bot = isUp
    ? `${status.state}. ${status.note}`
    : "no bot is running. A saved command counts once one does."
  return `${sideName(owner)}: set to ${control.enabled ? "on" : "off"}. ${bot}`
}

async function start(
  store: DocumentStore,
  owner: BotOwner,
  hours: string | undefined,
  now: number
): Promise<CommandResult> {
  const forMs = hours === undefined ? null : Math.round(Number(hours) * HOUR_MS)
  if (forMs !== null && !(Number.isSafeInteger(forMs) && forMs > 0))
    return failed(`Hours is ${JSON.stringify(hours)}. Give a number above 0.`)
  const { control, problem } = await readBotControl(store, owner)
  if (problem === "unreachable")
    return failed("The commands could not be read. Nothing was changed.")
  if (sideName(owner) === "paper" && control.mode === "live")
    return failed(
      "The paper bot's commands name real money. Nothing was changed. Use: start real"
    )
  const isPaperRun =
    sideName(owner) === "paper" && paperRunStart(control) !== null
  // A run with the lines of before is replaced by a new one, so its rule does not matter.
  const isReplaced = isPaperRun && hasOldLines(control)
  const wrong =
    control.plan === null || isReplaced
      ? null
      : (planProblem(control.plan) ??
        planPaceProblem(control.plan, control.mode))
  if (wrong !== null) return failed(wrong, "Nothing was changed.")
  // `armBot` would end a paper run and put a new account in its place.
  if (isPaperRun) {
    await startPaperRun(store, owner, now, false, forMs)
    return {
      ok: true,
      lines: [
        isReplaced
          ? "The paper run began under the lines of before, so a new paper run was started."
          : "The paper run goes on, with its account and its limits.",
        await statusLine(store, owner, now),
      ],
    }
  }
  const lost = await armBot(store, owner, now, forMs)
  if (lost.length > 0)
    return failed(
      `Nothing was started. These settings are lost: ${lost.join(", ")}. Save them on the Bot page first.`
    )
  return { ok: true, lines: [await statusLine(store, owner, now)] }
}

export async function runCommand(
  store: DocumentStore,
  [command, side, extra, ...rest]: readonly string[],
  now: number
): Promise<CommandResult> {
  const viewer: BotOwner = await getViewer()
  const real: BotOwner = { ...viewer, side: "real" }
  if (command === "status" && side === undefined)
    return {
      ok: true,
      lines: [
        await statusLine(store, viewer, now),
        await statusLine(store, real, now),
      ],
    }
  if ((side !== "paper" && side !== "real") || rest.length > 0)
    return failed(...USAGE)
  const owner = side === "real" ? real : viewer
  if (command === "start") return start(store, owner, extra, now)
  if (command !== "stop" || ![undefined, "sell", "hold"].includes(extra))
    return failed(...USAGE)
  if (extra !== undefined && side === "real")
    return failed(
      "Real money takes no sell or hold here: a stop keeps the setting of the Bot page. Nothing was changed."
    )
  await stopBot(
    store,
    owner,
    now,
    extra === undefined ? undefined : extra === "sell"
  )
  return { ok: true, lines: [await statusLine(store, owner, now)] }
}

/* v8 ignore start: the process around `runCommand` */
if (process.argv[1]?.endsWith("run-command.ts")) {
  try {
    const { ok, lines } = await runCommand(
      openDocuments(process.env),
      process.argv.slice(2),
      Date.now()
    )
    process.stdout.write(lines.map((line) => `${line}\n`).join(""))
    process.exitCode = ok ? 0 : 1
  } catch (error) {
    process.stderr.write(
      `It did not work. ${sentence(reasonOf(error))} Look with "status" what is set now.\n`
    )
    process.exitCode = 1
  }
}
