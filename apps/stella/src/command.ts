/** Runs a program to its end and gives back what it printed. */
import { spawn } from "node:child_process"

export interface Asked {
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
}
export type Command = (
  file: string,
  args: readonly string[],
  asked?: Asked
) => Promise<string>

/** The most that is kept of what a program said when it failed. */
const MOST_LETTERS = 500

export const command: Command = (
  file,
  args,
  { cwd, env, timeoutMs = 120_000 } = {}
) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, [...args], {
      cwd,
      env,
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
    })
    let out = ""
    let err = ""
    child.stdout.setEncoding("utf8").on("data", (part: string) => {
      out += part
    })
    child.stderr.setEncoding("utf8").on("data", (part: string) => {
      err = (err + part).slice(-MOST_LETTERS)
    })
    child.once("error", reject)
    child.once("close", (code) => {
      if (code === 0) resolve(out)
      // The arguments stay out of it: they can hold a message or a key.
      else
        reject(
          new Error(
            `${file} failed: ${(err || out).trim().slice(-MOST_LETTERS) || `it ended with ${code ?? "a signal"}`}`
          )
        )
    })
  })

/** The same, but every program starts behind `as`: as another user. */
export const commandAs =
  (as: readonly string[], run: Command = command): Command =>
  (file, args, asked) => {
    const [first, ...rest] = [...as, file, ...args]
    return run(first ?? file, rest, asked)
  }
