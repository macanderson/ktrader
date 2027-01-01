/**
 * What does the work behind a capability. A reader answers at once. A change comes in two
 * halves: `prepare` says what would happen and changes nothing, `run` does it. The only
 * caller of `run` is `carry.ts`.
 */
import type { Approval, WayIn } from "@ktrader/capabilities/approval"
import type {
  CapabilityName,
  InputOf,
  ChangeName,
  ReaderName,
} from "@ktrader/capabilities/registry"
import type { Viewer } from "@ktrader/db"

import type { Answer } from "../http"
import type { Tools } from "./tools"

export interface Context {
  viewer: Viewer
  tools: Tools
}
/** Whoever makes a change says how it was asked for, so that it is told later. */
export interface ChangeContext extends Context {
  via: WayIn
}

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
