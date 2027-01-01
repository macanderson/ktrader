/**
 * What the record of the account keeps of a change of the agent's keys (`../record/account.ts`):
 * everything that was chosen, so also the address that conversations and the key go to, and
 * never a key.
 */
import type { AgentSettingsAsked } from "../../lib/agent/provider"

import {
  chosenIn,
  type CredentialTools,
  readCredentials,
  type Saving,
} from "./credentials"

type Changing = Exclude<AgentSettingsAsked, { kind: "test" }>

function savingWrittenDown(asked: Saving): object {
  const { id, provider, place, key } = asked
  const chosen = chosenIn(asked)
  const sent = key === undefined ? "kept" : "new"
  // An address that is refused is left out: what was typed can hold a key or a password.
  if ("problem" in chosen) return { id, provider, endpoint: null, key: sent }
  const { name, api, endpoint, model, effort } = chosen
  return {
    ...{ id, name, provider, api, endpoint, model, effort, key: sent },
    ...(id === null && { place: place ?? "last" }),
  }
}

/** Ids say nothing once their keys are gone from the list, so the names and addresses stand beside them. */
export async function writtenDown(
  tools: CredentialTools,
  asked: Changing
): Promise<object> {
  if (asked.kind === "save")
    return { kind: asked.kind, ...savingWrittenDown(asked) }
  const list = await readCredentials(tools)
  const told = (id: string) => {
    const found = list.find((one) => one.id === id)
    return found ? { id, name: found.name, endpoint: found.endpoint } : { id }
  }
  return asked.kind === "remove"
    ? { kind: asked.kind, ...told(asked.id) }
    : { kind: asked.kind, keys: asked.ids.map(told) }
}
