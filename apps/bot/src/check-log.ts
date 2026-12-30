/**
 * Reads the whole signal log from its first line on and proves its chain, for the
 * paper bot and for the one with real money. The checks that run by themselves
 * begin at the newest checkpoint: this one trusts none. It only reads the log. When
 * all is well it writes new checkpoints.
 *
 * On the server it runs in a container of its own: docs/bot.md has the command. It
 * ends with 1 when a log does not add up or cannot be read.
 */
import process from "node:process"

import type { BotSide } from "@ktrader/core"
import {
  checkSignalLog,
  type DocumentStore,
  getViewer,
  openDocuments,
  readBotStatus,
} from "@ktrader/db"

import { reasonOf } from "./log"

const NAMES: Record<BotSide, string> = {
  paper: "The paper bot",
  real: "The bot with real money",
}

/** One paragraph about the log of one bot, and whether it adds up. */
export async function checkWholeLog(
  store: DocumentStore,
  side: BotSide
): Promise<{ ok: boolean; words: string }> {
  const owner = { ...(await getViewer()), side }
  const expected = (await readBotStatus(store, owner))?.signals ?? null
  const { ok, count, head, problem, notes } = await checkSignalLog(
    store,
    owner,
    expected,
    { all: true }
  )
  const result = ok
    ? `All ${count} lines were read, and none was changed. The last one is line ${head.seq} with the hash ${head.hash}.`
    : `The signal log does not add up. ${problem ?? ""} ${count} lines were read.`
  const end =
    expected === null
      ? ["There is no status to compare the end of the log with."]
      : []
  return {
    ok,
    words: [`${NAMES[side]}: ${result}`, ...end, ...notes].join(" "),
  }
}

async function run(): Promise<void> {
  const store = openDocuments(process.env)
  if (store.kind === "memory")
    throw new Error("BLOB_READ_WRITE_TOKEN is not set.")
  for (const side of ["paper", "real"] as const) {
    const { ok, words } = await checkWholeLog(store, side)
    process.stdout.write(`${words}\n`)
    if (!ok) process.exitCode = 1
  }
}

if (process.argv[1] === import.meta.filename)
  await run().catch((error: unknown) => {
    process.stderr.write(
      `The signal log could not be checked: ${reasonOf(error)}\n`
    )
    process.exitCode = 1
  })
