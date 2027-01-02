/**
 * What does the work behind a capability. A reader answers at once. A change comes in two
 * halves: `prepare` says what would happen and changes nothing, `run` does it. The only
 * caller of `run` is `carry.ts`.
 */
import type { Approval, WayIn } from "@ktrader/capabilities/approval"
import type { ArtifactCard } from "@ktrader/capabilities/artifact"
import type {
  CapabilityName,
  InputOf,
  ChangeName,
  ReaderName,
} from "@ktrader/capabilities/registry"
import type { Viewer } from "@ktrader/db"

import type { Answer } from "../http"
import type { AgentGiver } from "../record/giver"
import type { AskedWords } from "./asked-words"
import type { Tools } from "./tools"
import type { WebVisit } from "./web"

export interface Context {
  viewer: Viewer
  tools: Tools
  /** Fires once nobody waits for the answer any more. A change that has not begun by then does not begin. */
  over?: AbortSignal
  /** What one answer in the chat may still do on the web. A program that calls by itself has none. */
  web?: WebVisit
  /** What the owner wrote in the chat, for the changes that only their own words may cause. */
  words?: AskedWords
  /** The way in, and which agent it is, as `agent-name.ts` reads it from a request. */
  via?: WayIn
  agentId?: string
}
/** Whoever makes a change says how it was asked for, so that it is told later. */
export interface ChangeContext extends Context {
  /** Without `agentId` it is the name of the agent too. */
  via: WayIn
  /** The entry of this change in the log of changes. `carry.ts` adds it before it calls `run`. */
  change?: string
  /** The conversation in the app, or the wake of the shepherd. Null or left out for the other ways. */
  conversation?: string | null
  /** Hears of a report that was made, so that the chat can show it. */
  onReport?(card: ArtifactCard): void
}

/** The agent that makes a change, as the record of commands and changes keeps it. */
export const agentOf = ({
  via,
  agentId = via,
  change = null,
}: Pick<ChangeContext, "via" | "agentId"> & {
  change?: string | null
}): AgentGiver => ({ via, agentId, change })

/** What a change would do, in words for the owner. It is compared with a second one before it runs, so it holds nothing that moves by itself, such as a price. */
export type Plan = Pick<Approval, "summary" | "details">

export type Reader<Name extends CapabilityName> = (
  input: InputOf<Name>,
  context: Context
) => Promise<Answer<unknown>>

export interface Change<Name extends CapabilityName> {
  prepare(input: InputOf<Name>, context: ChangeContext): Promise<Answer<Plan>>
  /** Answers with one sentence that says what came of it. */
  run(input: InputOf<Name>, context: ChangeContext): Promise<Answer<string>>
  /**
   * The call that usually comes next, for an agent that knows nothing of ktrader. With it
   * the answer is that and what came of the change, and not what the caller has just sent.
   * `done` is what `run` answered.
   */
  next?(input: InputOf<Name>, done: string): string
}

export type Changes = {
  [Name in ChangeName]: Change<Name>
}
export type Readers = {
  [Name in ReaderName]: Reader<Name>
}

export const yes = <T>(value: T): Answer<T> => ({ ok: true, value })
export const no = (
  status: number,
  reason: string,
  error: string
): Answer<never> => ({ ok: false, status, refusal: { reason, error } })
