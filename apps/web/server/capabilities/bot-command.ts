/** Reads a bot before a change and gives it the command after the yes, through the service of the Bot page. */
import type { BotReading, SentCommand } from "../../app/bot/api"
import { readBot, sendCommand } from "../../app/api/bot/service"
import type { Answer } from "../http"
import { botWords } from "./change-words"
import { agentOf, type ChangeContext, type Context, no, yes } from "./handler"

/**
 * The bot as it stands, for a stop: also while its commands cannot be read. A stop
 * rests on nothing that they say, and it replaces damaged ones with ones that say off.
 */
export async function readingForStop(
  bot: string,
  { tools }: Context
): Promise<Answer<BotReading>> {
  const found = await tools.listedBot(bot)
  if (!found.ok) return found
  const answer = await readBot(found.value)
  if (answer.ok && answer.value.storage === "memory")
    return no(
      503,
      "no_file_storage",
      "There is no file storage, so the bot cannot be given a command."
    )
  return answer
}

/** The bot as it stands. Refuses while its commands cannot be read: nobody should decide on a guess. */
export async function readingOf(
  bot: string,
  context: Context
): Promise<Answer<BotReading>> {
  const answer = await readingForStop(bot, context)
  if (!answer.ok) return answer
  const { controlProblem } = answer.value
  if (controlProblem === "damaged" || controlProblem === "unreachable")
    return no(
      409,
      "no_commands",
      "The commands of this bot cannot be read, so nobody can tell what this would change. Look at the Bot page."
    )
  return answer
}

/** @param done What was done, once the bot has a name in it. */
export async function send(
  bot: string,
  command: SentCommand,
  context: ChangeContext,
  done: (name: string) => string
): Promise<Answer<string>> {
  const found = await context.tools.listedBot(bot)
  if (!found.ok) return found
  const answer = await sendCommand(found.value, command, agentOf(context))
  if (!answer.ok) {
    // `botNow` is for a page. An agent reads the bot with bot_status, in plain words.
    const { reason, error } = answer.refusal
    return no(answer.status, reason, error)
  }
  const words = done(botWords(answer.value.reading))
  return yes(
    answer.value.logged
      ? words
      : `${words} It could not be written to the list of commands.`
  )
}
