/** Who gave a bot its commands and changed the list of bots, as `bot_status`, `bot_history` and `bots_list` tell it to an agent. */
import type { WayIn } from "@ktrader/capabilities/approval"
import { writeBotStatus } from "@ktrader/db"
import { beforeEach, expect, it } from "vitest"

import { sendCommand } from "../../app/api/bot/service"
import {
  botStatus,
  NOW,
  OWNER,
  type TestTools,
  testTools,
} from "../testing/tools"
import { invokeWithWhy as invoke } from "../testing/invoke"

const PAPER = { ...OWNER, side: "paper" } as const

/** What this test reads of the answers. */
interface Told {
  newestCommands: { by: string; title: string }[]
  commands: { by: string; title: string }[]
  bot: { stopReason: string | null } | null
}

let tools: TestTools
beforeEach(async () => {
  tools = testTools()
  await writeBotStatus(tools.store, PAPER, botStatus("paper"))
})

const ask = async (name: string, via: WayIn): Promise<Told> => {
  const asker = { viewer: OWNER, tools, via, conversation: null }
  const answer = await invoke(name, { bot: "paper" }, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value.value as Told
}
/** Newest first. */
const givers = async () => {
  const [{ newestCommands }, { commands }] = await Promise.all([
    ask("bot_status", "shepherd"),
    ask("bot_history", "shepherd"),
  ])
  expect(newestCommands).toEqual(commands.slice(0, 5))
  return commands.map(({ by }) => by)
}

it("tells the owner's commands from those of each agent", async () => {
  const bot = await tools.bot("paper")
  await sendCommand(bot, { kind: "arm", forMs: null }, "page")
  for (const via of ["app", "mcp", "cli", "http", "shepherd"] as const)
    await ask("bot_stop", via)
  // An entry from before the list said who it was.
  await sendCommand(bot, { kind: "stop" })
  expect(await givers()).toEqual([
    expect.stringContaining("not written down"),
    "the shepherd",
    expect.stringContaining("HTTP"),
    expect.stringContaining("command line"),
    expect.stringContaining("MCP"),
    "the owner, through the agent in the app",
    "the owner, on the Bot page",
  ])
})

it("does not call a stop the owner's when an agent gave it", async () => {
  // What the bot writes after any stop that it was told.
  const stopReason = "stopped_by_owner"
  const status = { ...botStatus("paper"), stopReason, heartbeatTs: NOW }
  await writeBotStatus(tools.store, PAPER, status as never)
  await ask("bot_stop", "shepherd")
  const told = await ask("bot_status", "shepherd")
  expect(told.bot?.stopReason).toBe("stopped_by_command")
  expect(told.newestCommands[0]).toMatchObject({
    by: "the shepherd",
    title: "Stop",
  })
  expect(JSON.stringify(told)).not.toContain("stopped_by_owner")
})
