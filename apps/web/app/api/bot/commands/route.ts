import { requireOwner } from "../../../owner"

import { sendCommand } from "../service"
import { answerCommand, bodyOf } from "../tools"

/**
 * Arm, disarm, stop now or new limits. Each is one change of the bot's control
 * document, written to the list of commands first. No order is placed here:
 * the bot reads the document and acts on it.
 */
export async function POST(request: Request): Promise<Response> {
  const stranger = await requireOwner()
  if (stranger) return stranger
  const body = await bodyOf(request)
  return answerCommand(request, (tools) => sendCommand(tools, body))
}
