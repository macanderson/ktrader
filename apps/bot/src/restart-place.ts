/**
 * The place that a service runs this process in, so that a restart there goes on at once.
 *
 * A process that dies does not give its lease back, and the lease lasts for up to 90
 * seconds more. Usually nobody can tell a dead process from a silent one, so the next one
 * waits. A service can: it ends the last process of a place before it starts another one
 * there, as `deploy/aws/ktrader-bot@.service` does. `BOT_PLACE` names the place, and a
 * process does not wait for the lease of one that ran there before it.
 *
 * WHEN THE LAST ONE STILL RUNS ALL THE SAME, the two never trade at the same time. The
 * file `place.<BOT_PLACE>` in the journal's folder gets a line from every process that
 * starts there. A process adds its line before it reads the books. Each one looks right
 * before an order leaves whether its line is still the last one (`guarded`), and by then
 * the order is saved on this disk. So the one before sends nothing from that line on, and
 * the next one reads every order that has left. An order in there without an answer
 * counts as never sent only a minute later (`OrderLog.adopt` of the gateway), so one that
 * is still on its way is not lost.
 *
 * The file only grows, by one line for each start. So two processes that start at the same
 * moment are both in it, and they agree on which one is the last.
 *
 * Without a journal the two would have no disk in common. Then a place counts for
 * nothing, and the process waits for every lease.
 */
import { readFileSync } from "node:fs"
import { appendFile, readFile } from "node:fs/promises"
import { join } from "node:path"

import { ConfigError } from "./config"
import type { Env } from "./config"
import type { Log } from "./log"
import { reasonOf, sentence } from "./log"

export interface RestartPlace {
  /** Whether that process started here before this one. The service has ended it. */
  readonly ranBefore: (holder: string) => boolean
  /** Whether no other process has started here since this one did. */
  readonly isLatest: () => boolean
}

const linesOf = (text: string): string[] =>
  text.split("\n").filter((line) => line !== "")

/**
 * Notes that this process runs in the place now. Null without a place or a journal, and
 * when it cannot be noted: then the process waits for every lease.
 *
 * @param isNoted For the other threads of a process that has its line already: the first
 * thread wrote it before it started them.
 */
export async function openRestartPlace(
  env: Env,
  holder: string,
  log: Log,
  isNoted = false
): Promise<RestartPlace | null> {
  const name = env.BOT_PLACE?.trim() ?? ""
  if (name === "") return null
  if (!/^[\w-]{1,100}$/.test(name))
    throw new ConfigError(
      `BOT_PLACE is ${JSON.stringify(name)}. Set it to a name of letters, digits and dashes, or leave it out.`
    )
  const folder = env.BOT_JOURNAL_DIR?.trim() ?? ""
  if (folder === "") return null
  const path = join(folder, `place.${name}`)
  try {
    // Begins with a new line, because the line before can have been cut off.
    if (!isNoted) await appendFile(path, `\n${holder}\n`, { mode: 0o600 })
    const lines = linesOf(await readFile(path, "utf8"))
    const own = lines.indexOf(holder)
    if (own === -1) throw new Error("The line that was added is not there.")
    const before = new Set(lines.slice(0, own))
    return {
      // `start.ts` adds "-<attempt>" to the holder of a thread that was started again. The file has only the process.
      ranBefore: (other) =>
        before.has(other) || before.has(other.replace(/-\d+$/, "")),
      isLatest: () => {
        try {
          return linesOf(readFileSync(path, "utf8")).at(-1) === holder
        } catch {
          // Only the line of another process says that this one was replaced.
          return true
        }
      },
    }
  } catch (error) {
    log(
      "warn",
      `The bot cannot note on this computer's disk where it runs. So it waits for the lease of the process before it, up to 90 seconds. ${sentence(reasonOf(error))}`,
      { event: "place_failed" }
    )
    return null
  }
}
