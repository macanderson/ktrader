/**
 * The rows of the lake for `nightly.ts`, asked with `apps/lake/ask/lake` and the questions in `lake/`. An answer comes as
 * one text and through a slow channel, so a day is asked for in slices of some minutes.
 */
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { DAY_MS } from "@ktrader/core/variables/past"

import { parseLakeRow } from "./lake-events"
import type { Lake } from "./nightly"
import { nameOfDay } from "./tallies"

/**
 * An answer may have 256 MiB (`apps/lake/ask/README.md`). Ten minutes of the busiest hour have to stay below that. A
 * slice opens the files of its own minutes alone, about a hundred for each table (`lake/market-rows.sql`), so a shorter one
 * is fine. One of an hour and a half would name more than the 1,000 that ClickHouse takes, and then it lists the bucket.
 */
const SLICE_MS = 10 * 60_000
const TRIES = 3
/** No whole answer came: a session that broke. Every other end is the lake's answer, and the same the next time. */
const BROKEN = 2

const here = import.meta.dirname
const LAKE = join(here, "../../../../apps/lake/ask/lake")
const question = (name: string): string =>
  readFileSync(join(here, "lake", `${name}.sql`), "utf8")

interface Answer {
  code: number | null
  text: string
  problem: string
}

function askOnce(
  command: string,
  sql: string,
  parameters: Readonly<Record<string, string>>
): Promise<Answer> {
  return new Promise((done, fail) => {
    const asked = spawn(
      command,
      [
        ...["ask", "-", "--format", "JSONEachRow"],
        ...["--purpose", "ktrader-data#254: the variables' tallies of a day"],
        ...Object.entries(parameters).map(
          ([name, value]) => `--param_${name}=${value}`
        ),
      ],
      { stdio: ["pipe", "pipe", "pipe"] }
    )
    const [text, problem]: Buffer[][] = [[], []]
    asked.stdout.on("data", (part: Buffer) => text?.push(part))
    asked.stderr.on("data", (part: Buffer) => problem?.push(part))
    asked.on("error", fail)
    asked.on("close", (code) =>
      done({
        code,
        text: Buffer.concat(text ?? []).toString("utf8"),
        problem: Buffer.concat(problem ?? []).toString("utf8"),
      })
    )
    // A command that ended without reading says why by itself.
    asked.stdin.on("error", () => undefined)
    asked.stdin.end(sql)
  })
}

export function lakeAt(command = LAKE): Lake {
  async function ask(
    name: string,
    parameters: Readonly<Record<string, string>>
  ): Promise<string> {
    let problem = ""
    for (let attempt = 1; attempt <= TRIES; attempt++) {
      const answer = await askOnce(command, question(name), parameters)
      if (answer.code === 0) return answer.text
      problem = answer.problem.trim().slice(0, 500)
      if (answer.code !== BROKEN) break
    }
    throw new Error(`The lake did not answer ${name}.sql: ${problem}`)
  }

  return {
    async check(day) {
      const row = parseLakeRow(
        await ask("day-check", {
          day: nameOfDay(day),
          day_before: nameOfDay(day - 1),
        })
      )
      return { login: String(row.login), hidden: Number(row.hidden) }
    },
    async *rows({ asset, of }, from, until) {
      if (until - from > 2 * DAY_MS) throw new Error("Ask for one day.")
      for (let at = from; at < until; at += SLICE_MS) {
        const text = await ask(`${of}-rows`, {
          asset,
          from_ns: `${at}000000`,
          until_ns: `${Math.min(at + SLICE_MS, until)}000000`,
        })
        // Line by line: all of them as objects would need many times the room of the text.
        for (let start = 0; start < text.length;) {
          const end = text.indexOf("\n", start)
          const line = text.slice(start, end < 0 ? undefined : end)
          if (line !== "") yield parseLakeRow(line)
          start = end < 0 ? text.length : end + 1
        }
      }
    },
  }
}
