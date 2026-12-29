import { connection } from "next/server"

import { requireOwner } from "../../../owner"

import { readActivity } from "../service"
import { answer } from "../tools"

/** The newest lines of the bot's live log. One read from file storage. */
export async function GET(): Promise<Response> {
  await connection()
  return (await requireOwner()) ?? answer(readActivity)
}
