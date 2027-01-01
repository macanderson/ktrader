/**
 * A program of any language as a `Program`. It reads one JSON object a line and answers each `decide` with
 * one line, the list of its orders:
 *
 *   {"see": News}      no answer
 *   {"decide": Look}   [{"kind": "place", "request": {...}}] or []
 *
 * The types are those of `@ktrader/core/factory/program`. The replay waits for each answer, because what the
 * program hears next depends on it, so this uses two named pipes and no event of Node.
 *
 * What a program writes to its error output may hold prices of held-back days, so nobody sees it unless
 * `errors` says so (on open days). `wrap`, the command that it is started with, has to shut it off from the
 * network and from every file that an earlier start wrote: the judge runs a program more than once on the
 * same days, and one that could leave itself a note would know the results the second time.
 */
import { execFileSync, spawn } from "node:child_process"
import {
  closeSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  writeSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { StringDecoder } from "node:string_decoder"

import { ProgramError } from "@ktrader/core/factory/program"
import type { Program } from "@ktrader/core/factory/program"

export interface ProcessSettings {
  /** The program and its arguments. */
  command: readonly string[]
  /** Comes before the command, to take rights away from it. */
  wrap?: readonly string[]
  cwd?: string
  /** Then it is killed, and the reading is broken. */
  seconds: number
  errors?: "show"
}

/** An answer longer than this is none. */
const LONGEST = 1 << 20

/** Starts it. `runProgram` ends it. */
export function startProcess({
  command,
  wrap = [],
  cwd,
  seconds,
  errors,
}: ProcessSettings): Program {
  const folder = mkdtempSync(join(tmpdir(), "program-"))
  const [to, from] = [join(folder, "to"), join(folder, "from")]
  execFileSync("mkfifo", ["-m", "600", to, from])
  // The shell opens both pipes before it starts anything, so neither open below waits for the program.
  const child = spawn(
    "/bin/sh",
    [
      "-c",
      'to=$1; from=$2; shift 2; exec "$@" < "$to" > "$from"',
      "sh",
      ...[to, from],
      ...["timeout", "--kill-after=5", seconds.toString()],
      ...wrap,
      ...command,
    ],
    {
      cwd,
      // Logins and keys of the judge are in its environment.
      env: { PATH: process.env.PATH, LANG: "C.UTF-8" },
      detached: true,
      stdio: ["ignore", "ignore", errors === "show" ? "inherit" : "ignore"],
    }
  )
  child.on("error", () => undefined)
  child.unref()
  const { pid } = child
  if (pid === undefined) {
    rmSync(folder, { recursive: true })
    throw new Error("The shell did not start.")
  }
  const input = openSync(to, "w")
  const output = openSync(from, "r")
  const buffer = Buffer.alloc(1 << 16)
  // A letter of more than one byte can end in the next piece.
  const letters = new StringDecoder("utf8")
  let rest = ""

  const send = (message: unknown): void => {
    const bytes = Buffer.from(`${JSON.stringify(message)}\n`)
    try {
      for (let at = 0; at < bytes.length;) at += writeSync(input, bytes, at)
    } catch {
      throw new ProgramError("It ended before the days did.")
    }
  }
  const answer = (): unknown => {
    for (let end = rest.indexOf("\n"); ; end = rest.indexOf("\n")) {
      if (end >= 0) {
        const line = rest.slice(0, end)
        rest = rest.slice(end + 1)
        try {
          return JSON.parse(line)
        } catch {
          throw new ProgramError("Its answer is no JSON.")
        }
      }
      if (rest.length > LONGEST)
        throw new ProgramError("Its answer has no end.")
      const count = readSync(output, buffer)
      if (count === 0) throw new ProgramError("It ended before the days did.")
      rest += letters.write(buffer.subarray(0, count))
    }
  }

  return {
    see: (news) => send({ see: news }),
    decide(look) {
      send({ decide: look })
      // `runProgram` believes nothing in it.
      return answer() as ReturnType<Program["decide"]>
    },
    end() {
      closeSync(input)
      closeSync(output)
      try {
        process.kill(-pid, "SIGKILL")
      } catch {
        // It is over already, or it runs as another user and ends with its input or its time.
      }
      rmSync(folder, { recursive: true })
    },
  }
}
