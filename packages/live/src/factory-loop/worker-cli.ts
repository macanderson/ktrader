/**
 * A worker of the factory at a terminal. Somebody runs it: nothing starts it by itself.
 *
 *   KTRADER_AGENT=factory-dice pnpm --silent --filter @ktrader/live factory-work --dice
 *       has the ideas that are drawn by chance, without a model
 *   KTRADER_AGENT=<its name> pnpm --silent --filter @ktrader/live factory-work --kind session --jobs critique -- <command>
 *       gives the ticket to any command: `Work` as JSON on its input, and `Worked` as JSON on its output
 *
 * --times <n> works for so many tickets, one after the other, and ends sooner when none may go out. Unless given: 1.
 * --keep <NAME> leaves the command this variable. Otherwise it sees no variable but PATH, LANG and its own empty HOME: what
 * reads text from outside gets no keys of ktrader (docs/factory.md). Name the one key that a model needs.
 *
 * Two workers need two names: the critic of an idea is never its author. It calls ktrader through `apps/cli`.
 * Exit code: 0 done or no ticket, 1 failed, 2 wrong use.
 */
import { execFile, spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import { drawIdeas, seedOf } from "@ktrader/core/factory/dice"
import type { TicketJob } from "@ktrader/core/factory/ledger"
import { TICKET_JOBS } from "@ktrader/core/factory/ledger"
import type { Work } from "@ktrader/core/factory/ticket-work"
import { WORKER_KINDS } from "@ktrader/core/factory/workers"
import type { WorkerKind } from "@ktrader/core/factory/workers"

import { NoTicket, Refused, workOnce } from "./work-once"
import type { Call, Worked, Worker } from "./work-once"

const KTRADER =
  process.env.KTRADER_CLI ??
  fileURLToPath(
    new URL("../../../../apps/cli/bin/ktrader.mjs", import.meta.url)
  )
const MOST_OUTPUT = 32 * 1024 * 1024

/** The server has looked at the report and wrote nothing of it. Any other fault may come after it was written. */
const REFUSALS = /\((?:not_taken|no_experiment|no_row|bad_input|too_large)\)$/

/** The input goes by the standard input: an answer can be longer than one word of a command may be. */
const call: Call = (name, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [KTRADER, name, "--json", "-", "--output", "json"],
      { maxBuffer: MOST_OUTPUT },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve(JSON.parse(stdout))
          return
        }
        const words = stderr.trim() || error.message
        reject(
          words.includes("(no_ticket)")
            ? new NoTicket(words)
            : REFUSALS.test(words)
              ? new Refused(words)
              : new Error(`${name}: ${words}`)
        )
      }
    )
    child.stdin?.on("error", () => undefined)
    child.stdin?.end(JSON.stringify(input))
  })

const IDEAS_A_TICKET = 10
const dice = ({ id, until }: Work): Promise<Worked> =>
  Promise.resolve({
    // The end of the lease makes another try of the same ticket another draw.
    answer: {
      ideas: drawIdeas(seedOf(`${id} ${String(until)}`), IDEAS_A_TICKET),
    },
    ...{ cost: 0, usage: 0 },
  })

/** Runs the command of the user for one ticket. Its words on the error output go to the terminal. */
const byCommand =
  (command: string, args: readonly string[], keep: readonly string[]) =>
  (work: Work): Promise<Worked> =>
    new Promise((resolve, reject) => {
      const home = mkdtempSync(join(tmpdir(), "factory-work-"))
      const child = spawn(command, args, {
        stdio: ["pipe", "pipe", "inherit"],
        env: {
          ...{ HOME: home, TMPDIR: home },
          ...Object.fromEntries(
            ["PATH", "LANG", ...keep].flatMap((name) => {
              const value = process.env[name]
              return value === undefined ? [] : [[name, value]]
            })
          ),
        },
      })
      const parts: Buffer[] = []
      child.stdout.on("data", (part: Buffer) => parts.push(part))
      // A command that reads nothing closes it first, and that is no fault.
      child.stdin.on("error", () => undefined)
      child.stdin.end(JSON.stringify(work))
      const end = (then: () => void): void => {
        rmSync(home, { recursive: true, force: true })
        then()
      }
      child.on("error", (error) => {
        end(() => {
          reject(error)
        })
      })
      child.on("close", (code) => {
        end(() => {
          if (code !== 0) {
            reject(new Error(`${command} ended with ${String(code)}.`))
            return
          }
          const text = Buffer.concat(parts).toString("utf8")
          try {
            const {
              cost = null,
              usage = null,
              ...rest
            } = JSON.parse(text) as Partial<Worked>
            resolve({ ...rest, cost, usage })
          } catch {
            reject(
              new Error(
                `${command} did not print {"answer", "cost", "usage"} as JSON but: ${text.slice(0, 500)}`
              )
            )
          }
        })
      })
    })

class WrongUse extends Error {}
const oneOf = <T extends string>(all: readonly T[], word: string): T => {
  const found = all.find((one) => one === word)
  if (found === undefined)
    throw new WrongUse(`${word} is none of ${all.join(", ")}.`)
  return found
}

function workerOf(): { worker: Worker; times: number } {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dice: { type: "boolean", default: false },
      kind: { type: "string", default: "session" },
      jobs: { type: "string" },
      times: { type: "string", default: "1" },
      keep: { type: "string", multiple: true, default: [] },
    },
  })
  const [command, ...args] = positionals
  const times = Number(values.times)
  if (!Number.isInteger(times) || times < 1)
    throw new WrongUse("--times takes a whole number from 1 on.")
  if (values.dice === (command !== undefined))
    throw new WrongUse("Give either --dice or a command after --.")
  if (!process.env.KTRADER_AGENT?.trim())
    throw new WrongUse("Name this worker in KTRADER_AGENT.")
  const kind: WorkerKind = values.dice
    ? "lab"
    : oneOf(WORKER_KINDS, values.kind)
  const jobs: TicketJob[] | undefined = values.dice
    ? ["ideas"]
    : values.jobs?.split(",").map((job) => oneOf(TICKET_JOBS, job.trim()))
  return {
    times,
    worker: {
      kind,
      ...(jobs && { jobs }),
      work:
        command === undefined ? dice : byCommand(command, args, values.keep),
      every: (ms, beat) => {
        const timer = setInterval(beat, ms)
        return () => {
          clearInterval(timer)
        }
      },
    },
  }
}

try {
  const { worker, times } = workerOf()
  for (let done = 0; done < times; done++) {
    const ended = await workOnce(call, worker)
    process.stdout.write(
      `${ended ? `${ended.id}: ${ended.says}` : "No ticket may go out now."}\n`
    )
    if (!ended) break
  }
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`
  )
  process.exitCode = error instanceof WrongUse ? 2 : 1
}
