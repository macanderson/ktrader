/**
 * A bot that runs next to the browser, for the tests of the Bot page that need to
 * see what the bot does with a command.
 *
 * The web app may not use the bot's code, and neither may its tests. So the bot
 * is a program of its own: `stand-in.ts` in `apps/bot/src/testing` trades a made-up
 * contract with paper money, and `stand-in-kalshi.ts` there trades on a stand-in for
 * Kalshi on this computer. Neither has a key or settings of this machine. The page
 * finds the documents in the folder that both know by name.
 */
import { spawn } from "node:child_process"
import { once } from "node:events"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { BOT_SAMPLE_NOW, deskFolder } from "./bot-desk-folder"

const APP = fileURLToPath(new URL("..", import.meta.url))

export interface Desk {
  /** Lets the bot on paper read its commands and go on. Comes back when it has ended and left its documents. */
  goOn(): Promise<void>
  /** Ends the program, whatever it is doing, and removes its documents. */
  close(): Promise<void>
}

/** Starts the bot on paper for the sample with this name. Comes back when it holds one contract. */
export const openDesk = (name: string): Promise<Desk> =>
  start("stand-in.ts", name, "holding")

/** Starts the bot with real money. Comes back when it runs, in the main one of its two accounts. It reads its commands all the time. */
export const openKalshiDesk = (name: string): Promise<Desk> =>
  start("stand-in-kalshi.ts", name, "running")

/** Starts a program and comes back once it has said `word`. */
async function start(
  program: string,
  name: string,
  word: string
): Promise<Desk> {
  const folder = deskFolder(name)
  await rm(folder, { recursive: true, force: true })
  const bot = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      `src/testing/${program}`,
      folder,
      String(BOT_SAMPLE_NOW),
    ],
    {
      cwd: join(APP, "..", "bot"),
      // Nothing of this machine's settings reaches it.
      env: { NODE_ENV: "test" },
    }
  )
  let said = ""
  const ended = once(bot, "close")
  const isReady = new Promise<void>((resolve) => {
    bot.stdout.on("data", (part: Buffer) => {
      said += part.toString()
      if (said.includes(word)) resolve()
    })
  })
  bot.stderr.on("data", (part: Buffer) => {
    said += part.toString()
  })
  await Promise.race([
    isReady,
    ended.then(() => {
      throw new Error(`The bot ended before it said "${word}".\n${said}`)
    }),
  ])
  return {
    async goOn() {
      bot.stdin.end("go on\n")
      await ended
      if (bot.exitCode !== 0) throw new Error(`The bot failed.\n${said}`)
    },
    async close() {
      if (bot.exitCode === null && bot.signalCode === null) {
        bot.kill()
        await ended
      }
      await rm(folder, { recursive: true, force: true })
    },
  }
}
