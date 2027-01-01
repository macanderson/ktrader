/** The commands that a bot was given and the changes of the list of bots, as an agent reads them: when, by whom, and what came of each. */
import type { Giver } from "../record/giver"
import type { ListChanges } from "../../app/api/bots/list-log"
import type { CommandEntry, CommandList } from "../../app/bot/api"
import { commandWords } from "../../app/bot/words"
import { at } from "./plain"

const GIVERS: Record<Giver, string> = {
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
      ? GIVERS[by as Giver]
      : by

/** Which agent it was, and its entry in the log of changes. Nothing for a person or an older entry. */
export const agentWords = ({ caller }: Pick<CommandEntry, "caller">) =>
  caller?.kind === "agent"
    ? { agent: caller.agentId, change: caller.change }
    : {}

/** The newest commands, newest first. */
export const plainCommands = (commands: CommandList, most?: number) =>
  commands.state === "ready"
    ? commands.entries.slice(0, most).map((entry) => ({
        time: at(entry.ts),
        by: givenBy(entry.by),
        ...agentWords(entry),
        ...commandWords(entry),
      }))
    : commands

/** Changes of the list of bots, newest first. */
export const plainListChanges = (changes: ListChanges) =>
  changes.state === "ready"
    ? changes.entries.map(({ ts, by, caller, what, outcome }) => ({
        time: at(ts),
        by: givenBy(by),
        ...agentWords({ caller }),
        what,
        outcome: outcome ?? "The answer got lost. It may or may not be made.",
      }))
    : changes
