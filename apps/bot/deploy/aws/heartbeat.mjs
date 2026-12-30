/**
 * Says whether the bot shows a sign of life. `ktrader-bot heartbeat` runs this once
 * a minute in a container of its own, next to the bot's, and tells AWS only when the
 * answer is yes.
 *
 * It asks the store where the bot leaves its status, as the Bot page does. So it also
 * notices a bot whose process runs but that hangs or can no longer save.
 *
 * Ends with 0 for a living bot and with 1 for a silent one or when nobody can tell.
 */
import process from "node:process"

import { isBotSilent } from "@ktrader/core/bot"
import { getViewer, openDocuments, readBotStatus } from "@ktrader/db"

import { reasonOf } from "../../src/log"

/**
 * @param {import("@ktrader/db").DocumentStore} store
 * @param {number} now
 * @returns {Promise<{ isAlive: boolean, says: string }>}
 */
export async function signOfLife(store, now) {
  if (store.kind === "memory")
    return { isAlive: false, says: "BLOB_READ_WRITE_TOKEN is not set." }
  const status = await readBotStatus(store, await getViewer())
  if (!status) return { isAlive: false, says: "The bot has left no status." }
  const seconds = Math.round((now - status.heartbeatTs) / 1_000)
  return {
    isAlive: !isBotSilent(status.heartbeatTs, now),
    says: `The bot's last sign of life is ${seconds} seconds old.`,
  }
}

if (process.argv[1] === import.meta.filename) {
  const { isAlive, says } = await signOfLife(
    openDocuments(process.env),
    Date.now()
  ).catch(
    /** @param {unknown} error */ (error) => ({
      isAlive: false,
      says: `The status could not be read: ${reasonOf(error)}`,
    })
  )
  process.stdout.write(`${says}\n`)
  process.exitCode = isAlive ? 0 : 1
}
