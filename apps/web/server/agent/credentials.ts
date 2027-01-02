/**
 * The keys that pay for the agent's models, in the order in which they are used. Each has a
 * provider, a model and an effort of its own, and one provider can have several keys.
 *
 * Kept in `agent/<account>/credentials.json` in file storage. Until the first change there, what
 * `agent/<account>/provider.json` held counts: one key for each provider, and the one in use
 * first. Nothing writes that older document any more, but that a key removed here goes there too.
 */
import { randomUUID } from "node:crypto"

import { DEFAULT_EFFORT, DEFAULT_MODEL } from "@ktrader/agent/claude"
import {
  type Api,
  ANTHROPIC_ENDPOINT,
  type Effort,
  isKey,
  isModelName,
  OPENROUTER_ENDPOINT,
  type Provider,
  readEndpoint,
} from "@ktrader/agent/provider"
import type { Viewer } from "@ktrader/db"
import { isSuperUser, tenantOf } from "@ktrader/db/tenant"
import { tenantFolder } from "@ktrader/db/tenant-documents"
import {
  type Check,
  isMoment,
  isText,
  listOf,
  oneOf,
  orMissing,
  orNull,
  shape,
} from "@ktrader/db/check"
import { jsonDocument, updateDocument } from "@ktrader/db/documents"

import {
  type AgentSettingsAsked,
  type KeyShown,
  MOST_NAME,
  PROVIDER_IDS,
  PROVIDER_NAMES,
  type ProviderId,
} from "../../lib/agent/provider"
import { no, yes } from "../capabilities/handler"
import type { Tools } from "../capabilities/tools"
import type { Answer } from "../http"

import { openKey, type SealedKey, sealKey } from "./key"

export interface CredentialTools extends Pick<Tools, "store" | "env" | "now"> {
  viewer: Viewer
}

interface Saved extends Provider {
  id: string
  name: string
  of: ProviderId
  /** Null for a key of the server itself. */
  key: SealedKey | null
}
interface SavedList {
  version: 1
  /** The first one is used first. */
  credentials: Saved[]
}
type Before = Omit<Saved, "id" | "name" | "of">
type SavedBefore = Partial<Record<ProviderId, Before>>

const providerParts = {
  api: oneOf<Api>({ anthropic: true, openai: true }),
  endpoint: isText,
  model: isText,
  effort: orNull(
    oneOf<Effort>({
      low: true,
      medium: true,
      high: true,
      xhigh: true,
      max: true,
    })
  ),
  key: orNull(
    shape<SealedKey>({ sealed: isText, sealedWith: isText, savedTs: isMoment })
  ),
}
const isOf = oneOf<ProviderId>({
  anthropic: true,
  openrouter: true,
  other: true,
})
const isList = shape<SavedList>({
  version: (value): value is 1 => value === 1,
  credentials: listOf(
    shape<Saved>({ id: isText, name: isText, of: isOf, ...providerParts })
  ),
})
const isBefore = orMissing(shape<Before>(providerParts))
const isOlder = shape<{ version: 1; used: ProviderId; providers: SavedBefore }>(
  {
    version: (value): value is 1 => value === 1,
    used: isOf,
    providers: shape<SavedBefore>({
      anthropic: isBefore,
      openrouter: isBefore,
      other: isBefore,
    }) as Check<SavedBefore>,
  }
)

const listOfViewer = (viewer: Viewer) =>
  jsonDocument(`${tenantFolder("agent", viewer)}credentials.json`, (saved) =>
    isList(saved) ? saved : null
  )
const olderOf = (viewer: Viewer) =>
  jsonDocument(`${tenantFolder("agent", viewer)}provider.json`, (saved) =>
    isOlder(saved) ? saved : null
  )

/** Where a provider is, and what answers there until the owner says something else. */
const AT_FIRST: Record<ProviderId, Provider> = {
  anthropic: {
    api: "anthropic",
    endpoint: ANTHROPIC_ENDPOINT,
    model: DEFAULT_MODEL,
    effort: DEFAULT_EFFORT,
  },
  openrouter: {
    api: "openai",
    endpoint: OPENROUTER_ENDPOINT,
    model: "~anthropic/claude-opus-latest",
    effort: DEFAULT_EFFORT,
  },
  other: { api: "openai", endpoint: "", model: "", effort: null },
}

/** The keys that this deployment brings along, by the id that they have in the list. */
const SERVER_IDS = {
  anthropic: "server-anthropic",
  openrouter: "server-openrouter",
} as const
/** Those keys are the super user's. A member has the keys that they saved, and nothing falls back to these. */
const keyOfServer = (
  { env, viewer }: Pick<CredentialTools, "env" | "viewer">,
  of: ProviderId
): string | null =>
  isSuperUser(viewer)
    ? (of === "anthropic"
        ? env.ANTHROPIC_API_KEY?.trim()
        : of === "openrouter"
          ? env.OPENROUTER_API_KEY?.trim()
          : "") || null
    : null
const idOfServer = (of: ProviderId): string | null =>
  of === "other" ? null : SERVER_IDS[of]
export const isOfServer = (id: string): boolean =>
  Object.values(SERVER_IDS).some((one) => one === id)

const ofServer = (
  of: ProviderId,
  { api, endpoint, model, effort }: Provider = AT_FIRST[of]
): Saved => ({
  id: idOfServer(of) ?? of,
  name: PROVIDER_NAMES[of],
  of,
  ...{ api, endpoint, model, effort, key: null },
})

/** Whose key it is, and for which server. The path behind the server's name may be corrected without a new key. */
const ownerOf = (viewer: Viewer, endpoint: string): string =>
  `${tenantOf(viewer)} ${new URL(endpoint).origin}`

/** What the older document held, as a list. */
async function readOlder(tools: CredentialTools): Promise<Saved[]> {
  const { store, viewer } = tools
  const { value } = await olderOf(viewer).load(store)
  if (!value) return []
  const { used, providers } = value
  return [used, ...PROVIDER_IDS.filter((id) => id !== used)].flatMap((of) => {
    const before = providers[of]
    if (before?.key)
      return [{ ...before, id: of, name: PROVIDER_NAMES[of], of }]
    return keyOfServer(tools, of) === null ? [] : [ofServer(of, before)]
  })
}

/** The list as it holds now: the server's own keys stand in it for as long as the server has them. */
const withServer = (
  list: readonly Saved[],
  tools: CredentialTools
): Saved[] => {
  const there = PROVIDER_IDS.filter((of) => keyOfServer(tools, of) !== null)
  return [
    ...list.filter(({ id, of }) => !isOfServer(id) || there.includes(of)),
    ...there
      .filter((of) => !list.some(({ id }) => id === idOfServer(of)))
      .map((of) => ofServer(of)),
  ]
}

export interface Credential extends Provider {
  id: string
  name: string
  of: ProviderId
  shown: KeyShown
  /** Never leaves the server. Null when it can no longer be opened. */
  key: string | null
}

export async function readCredentials(
  tools: CredentialTools
): Promise<Credential[]> {
  const { store, viewer, env } = tools
  const { value } = await listOfViewer(viewer).load(store)
  const list = value?.credentials ?? (await readOlder(tools))
  return withServer(list, tools).map(({ key: sealed, ...rest }) => {
    const key = sealed
      ? openKey(sealed, ownerOf(viewer, rest.endpoint), env)
      : keyOfServer(tools, rest.of)
    return {
      ...rest,
      key,
      shown: {
        state: !sealed ? "environment" : key === null ? "unreadable" : "saved",
        savedTs: sealed?.savedTs ?? null,
      },
    }
  })
}

/** Changes the list. `change` can run more than once, and refuses with an answer. */
async function changeList(
  tools: CredentialTools,
  change: (list: readonly Saved[]) => Saved[] | Answer<never>
): Promise<Answer<null>> {
  const older = await readOlder(tools)
  let problem: Answer<never> | null = null
  await updateDocument(
    tools.store,
    listOfViewer(tools.viewer),
    (saved): SavedList | null => {
      const next = change(withServer(saved?.credentials ?? older, tools))
      problem = Array.isArray(next) ? null : next
      return Array.isArray(next) ? { version: 1, credentials: next } : null
    }
  )
  return problem ?? yes(null)
}

const GONE = no(
  404,
  "no_credential",
  "That key is not in the list any more. Load the page again."
)

export type Saving = Omit<Extract<AgentSettingsAsked, { kind: "save" }>, "kind">

/** What goes with a key as it is saved, without the key, or what is wrong with the address. The record of the account reads it too. */
export function chosenIn({
  name,
  provider: of,
  api,
  endpoint,
  model,
  effort,
}: Saving): Omit<Saved, "id" | "key"> | { problem: string } {
  const isFixed = of !== "other"
  const where = isFixed ? AT_FIRST[of] : readEndpoint(api, endpoint)
  if ("problem" in where) return where
  return {
    name: name.trim().slice(0, MOST_NAME) || PROVIDER_NAMES[of],
    of,
    api: isFixed ? AT_FIRST[of].api : api,
    endpoint: where.endpoint,
    model: model.trim(),
    effort,
  }
}

/** Adds a key, or changes one in the list. Answers with its id. */
export async function saveCredential(
  tools: CredentialTools,
  asked: Saving
): Promise<Answer<string>> {
  const { viewer, env, now } = tools
  const { id, provider: of, key, place } = asked
  const rest = chosenIn(asked)
  if ("problem" in rest) return no(400, "bad_endpoint", rest.problem)
  if (!isModelName(rest.model))
    return no(
      400,
      "bad_model",
      "Enter the name of the model as the provider writes it, without spaces."
    )
  const owner = ownerOf(viewer, rest.endpoint)
  let sealed: SealedKey | null = null
  if (key !== undefined) {
    if (!isKey(key.trim()))
      return no(
        400,
        "bad_key",
        "That is not a whole key. Copy it again from the provider's page."
      )
    sealed = sealKey(key.trim(), owner, { env, now: now() })
    if (!sealed)
      return no(
        503,
        "no_lock",
        "This server has no secret to lock the key with. Set OWNER_ACCESS_KEY, then deploy again."
      )
  }
  if (id === null) {
    if (!sealed) return no(400, "no_key", "Enter the key of this provider.")
    const added: Saved = { id: randomUUID(), ...rest, key: sealed }
    const saved = await changeList(tools, (list) =>
      place === "first" ? [added, ...list] : [...list, added]
    )
    return saved.ok ? yes(added.id) : saved
  }
  const saved = await changeList(tools, (list) => {
    const before = list.find((one) => one.id === id)
    if (!before || before.of !== of) return GONE
    // The server's own key has no other one in its place: that would be a key of its own in the list.
    if (isOfServer(id) && sealed)
      return no(
        400,
        "bad_key",
        "This key belongs to the server. Add yours as another one."
      )
    const isKept =
      before.key === null ||
      (ownerOf(viewer, before.endpoint) === owner &&
        openKey(before.key, owner, env) !== null)
    if (!sealed && !isKept)
      return no(
        400,
        "no_key",
        "Enter the key again. The saved one is for another address, or it can no longer be opened."
      )
    return list.map((one) =>
      one.id === id ? { id, ...rest, key: sealed ?? before.key } : one
    )
  })
  return saved.ok ? yes(id) : saved
}

export async function removeCredential(
  tools: CredentialTools,
  id: string
): Promise<Answer<null>> {
  if (isOfServer(id))
    return no(
      400,
      "of_server",
      "This key belongs to the server. Take it out of the server's settings."
    )
  const removed = await changeList(tools, (list) =>
    list.some((one) => one.id === id)
      ? list.filter((one) => one.id !== id)
      : GONE
  )
  // A key that came from the older document has its provider's name as its id.
  const of = PROVIDER_IDS.find((one) => one === id)
  if (removed.ok && of)
    await updateDocument(tools.store, olderOf(tools.viewer), (older) => {
      const before = older?.providers[of]
      return older && before?.key
        ? {
            ...older,
            providers: { ...older.providers, [of]: { ...before, key: null } },
          }
        : null
    })
  return removed
}

/** Puts these first, in this order. The others stay behind them as they were. */
export const orderCredentials = (
  tools: CredentialTools,
  ids: readonly string[]
): Promise<Answer<null>> =>
  changeList(tools, (list) => {
    const first = [...new Set(ids)].map((id) =>
      list.find((one) => one.id === id)
    )
    if (!first.every((one) => one !== undefined)) return GONE
    return [...first, ...list.filter(({ id }) => !ids.includes(id))]
  })

/** What an agent asks to change about a key that is there, as a whole. */
export async function savingWith(
  {
    id,
    model,
    effort,
  }: {
    id?: string | undefined
    model?: string | undefined
    effort?: Effort | null | undefined
  },
  tools: CredentialTools
): Promise<Answer<Saving>> {
  const credentials = await readCredentials(tools)
  const found =
    id === undefined ? credentials[0] : credentials.find((one) => one.id === id)
  if (!found)
    return no(
      409,
      "no_key",
      id === undefined
        ? "The agent has no key yet. The owner enters one in the settings, under Agent."
        : "There is no key with that id. agent_settings_read lists them."
    )
  const { name, of, api, endpoint, ...now } = found
  return yes({
    ...{ id: found.id, name, provider: of, api, endpoint },
    model: model ?? now.model,
    effort: effort === undefined ? now.effort : effort,
  })
}
