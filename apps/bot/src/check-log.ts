/**
 * Reads the whole signal log from its first line on and proves its chain, for every bot
 * of the list, also for one that was put away. The checks that run by themselves
 * begin at the newest checkpoint: this one trusts none. It only reads the log. When
 * all is well it writes new checkpoints.
 *
 * On the server it runs in a container of its own: docs/bot.md has the command. It
 * ends with 1 when a log does not add up or cannot be read.
 */
import process from "node:process"

import { type ListedBot, OLD_BOTS } from "@ktrader/core/bots/list"
import {
  checkSignalLog,
  type DocumentStore,
  getViewer,
  openDocuments,
  ownerOfBot,
  readBotList,
  readBotStatus,
} from "@ktrader/db"

import { reasonOf } from "./log"

/** One paragraph about the log of one bot, and whether it adds up. */
export async function checkWholeLog(
  store: DocumentStore,
  bot: ListedBot
): Promise<{ ok: boolean; words: string }> {
  const owner = ownerOfBot(await getViewer(), bot)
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
    words: [`${bot.name}: ${result}`, ...end, ...notes].join(" "),
  }
}

async function run(): Promise<void> {
  const store = openDocuments(process.env)
  if (store.kind === "memory")
    throw new Error("BLOB_READ_WRITE_TOKEN is not set.")
  const list = await readBotList(store, await getViewer())
  if (!list)
    process.stdout.write("The list of bots is damaged. Two are checked.\n")
  for (const bot of list?.bots ?? OLD_BOTS) {
    const { ok, words } = await checkWholeLog(store, bot)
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
