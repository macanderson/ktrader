/** The commands that a bot was given, as an agent reads them: when, by whom, and what came of each. */
import type { WayIn } from "@ktrader/capabilities/approval"

import type { CommandList } from "../../app/bot/api"
import { commandWords } from "../../app/bot/words"
import { at } from "./plain"

const GIVERS: Record<"page" | WayIn, string> = {
  page: "the owner, on the Bot page",
  app: "the owner, through the agent in the app",
  mcp: "another agent, over MCP",
  cli: "the owner or another agent, with the command line",
  http: "a program, over HTTP",
  shepherd: "the shepherd",
}
/** Who gave a command, from `CommandEntry.by`. */
export const givenBy = (by: string | undefined): string =>
  by === undefined
    ? "not written down, because the list did not say it yet"
    : Object.hasOwn(GIVERS, by)
      ? GIVERS[by as keyof typeof GIVERS]
      : by

/** The newest commands, newest first. */
export const plainCommands = (commands: CommandList, most?: number) =>
  commands.state === "ready"
    ? commands.entries.slice(0, most).map((entry) => ({
        time: at(entry.ts),
        by: givenBy(entry.by),
        ...commandWords(entry),
      }))
    : commands
