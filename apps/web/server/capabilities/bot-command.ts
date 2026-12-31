/** Reads a bot before a change and gives it the command after the yes, through the service of the Bot page. */
import type { BotCommand, BotReading } from "../../app/bot/api"
import { readBot, sendCommand } from "../../app/api/bot/service"
import type { BotSide } from "../../app/bot/side"
import type { Answer } from "../http"
import { type ChangeContext, type Context, no, yes } from "./handler"

/** The bot as it stands. Refuses while its commands cannot be read: nobody should decide on a guess. */
export async function readingOf(
  side: BotSide,
  { tools }: Context
): Promise<Answer<BotReading>> {
  const answer = await readBot(await tools.bot(side))
  if (!answer.ok) return answer
  const { controlProblem, storage } = answer.value
  if (storage === "memory")
    return no(
      503,
      "no_file_storage",
      "There is no file storage, so the bot cannot be given a command."
    )
  if (controlProblem === "damaged" || controlProblem === "unreachable")
    return no(
      409,
      "no_commands",
      "The commands of this bot cannot be read, so nobody can tell what this would change. Look at the Bot page."
    )
  return answer
}

export async function send(
  side: BotSide,
  command: BotCommand,
  { tools, via }: ChangeContext,
  done: string
): Promise<Answer<string>> {
  const answer = await sendCommand(await tools.bot(side), command, via)
  if (!answer.ok) return answer
  return yes(
    answer.value.logged
      ? done
      : `${done} It could not be written to the list of commands.`
  )
}
