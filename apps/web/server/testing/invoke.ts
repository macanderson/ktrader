/**
 * `invoke` for a test that is not about the reason of a change: gives one, with an expected
 * result, wherever the capability asks for them and the test says none.
 */
import { CAPABILITIES, isCapabilityName } from "@ktrader/capabilities/registry"

import { type Asker, invoke } from "../capabilities/invoke"

export const withWhy = (name: string, input: object): object =>
  isCapabilityName(name) && "reason" in CAPABILITIES[name].input.shape
    ? { reason: "A test.", expected: "Nothing.", ...input }
    : input

export const invokeWithWhy = (
  name: string,
  input: unknown,
  asker: Asker
): ReturnType<typeof invoke> =>
  invoke(name, withWhy(name, input as object), asker)
