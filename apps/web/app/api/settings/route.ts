import { connection } from "next/server"

import { requireOwner } from "../../owner"

import { readAccount, saveAccount } from "./service"
import { answer, answerChange, bodyOf } from "./tools"

/** The settings that the account holds, and which of all settings its plan leaves out. */
export async function GET(): Promise<Response> {
  await connection()
  const stranger = await requireOwner()
  if (stranger) return stranger
  return answer(readAccount)
}

/** Saves one or more of them. */
export async function POST(request: Request): Promise<Response> {
  const stranger = await requireOwner()
  if (stranger) return stranger
  const body = await bodyOf(request)
  return answerChange(request, (tools) => saveAccount(tools, body))
}
