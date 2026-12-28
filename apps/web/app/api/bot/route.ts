import { connection } from "next/server"

import { requireOwner } from "../../owner"

import { readBot } from "./service"
import { answer } from "./tools"

/** The bot as it stands: what the owner wants from it and what it last said. Two reads from file storage. */
export async function GET(): Promise<Response> {
  await connection()
  return (await requireOwner()) ?? answer(readBot)
}
