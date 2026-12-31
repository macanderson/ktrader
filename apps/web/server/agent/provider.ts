/**
 * Which model answers for the agent: what the owner saved, and what holds until then. Each
 * provider keeps its own key, model and effort, so going back to one needs nothing again.
 *
 * Kept in `agent/<account>/provider.json` in file storage. A document that cannot be read
 * counts as none: the settings page then writes a new one, and only the key is lost.
 */
import { problemWords } from "@ktrader/agent/turn"
import { ModelError } from "@ktrader/agent/answer"
import { listClaudes } from "@ktrader/agent/anthropic"
import { askModel, type Connection } from "@ktrader/agent/ask"
import {
  type Claude,
  claudeFor,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  effortFor,
  KNOWN_CLAUDES,
} from "@ktrader/agent/claude"
import {
  type Api,
  ANTHROPIC_ENDPOINT,
  type Effort,
  isAnthropic,
  isKey,
  isModelName,
  OPENROUTER_ENDPOINT,
  type Provider,
  readEndpoint,
} from "@ktrader/agent/provider"
import type { Viewer } from "@ktrader/db"
import {
  type Check,
  isMoment,
  isText,
  oneOf,
  orMissing,
  orNull,
  shape,
} from "@ktrader/db/check"
import { jsonDocument, updateDocument } from "@ktrader/db/documents"

import {
  type AgentSettingsAsked,
  type AgentSettingsShown,
  type KeyShown,
  PROVIDER_IDS,
  PROVIDER_NAMES,
  type ProviderId,
  type TestShown,
} from "../../lib/agent/provider"
import { no, yes } from "../capabilities/handler"
import type { Tools } from "../capabilities/tools"
import type { Answer } from "../http"

import { openKey, type SealedKey, sealKey } from "./key"
import { missingForAgent } from "./settings"

export interface ProviderTools extends Pick<Tools, "store" | "env" | "now"> {
  viewer: Viewer
  fetch?: typeof fetch
}

interface SavedProvider extends Provider {
  key: SealedKey | null
}
interface SavedAgent {
  version: 1
  used: ProviderId
  providers: Partial<Record<ProviderId, SavedProvider>>
}

const isSavedProvider: Check<SavedProvider> = shape<SavedProvider>({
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
})
const isSavedAgent = shape<SavedAgent>({
  version: (value): value is 1 => value === 1,
  used: oneOf<ProviderId>({ anthropic: true, openrouter: true, other: true }),
  providers: shape<SavedAgent["providers"]>({
    anthropic: orMissing(isSavedProvider),
    openrouter: orMissing(isSavedProvider),
    other: orMissing(isSavedProvider),
  }) as Check<SavedAgent["providers"]>,
})

const documentOf = ({ userId }: Viewer) =>
  jsonDocument(`agent/${userId}/provider.json`, (saved) =>
    isSavedAgent(saved) ? saved : null
  )

/** What holds for a provider until the owner says something else. */
const AT_FIRST: Record<ProviderId, SavedProvider> = {
  anthropic: {
    key: null,
    api: "anthropic",
    endpoint: ANTHROPIC_ENDPOINT,
    model: DEFAULT_MODEL,
    effort: DEFAULT_EFFORT,
  },
  openrouter: {
    key: null,
    api: "openai",
    endpoint: OPENROUTER_ENDPOINT,
    model: "~anthropic/claude-opus-latest",
    effort: DEFAULT_EFFORT,
  },
  other: { key: null, api: "openai", endpoint: "", model: "", effort: null },
}

/** The keys that this deployment brings along. One that was entered in the app comes first. */
const keyOfServer = (env: Tools["env"], id: ProviderId): string | null =>
  (id === "anthropic"
    ? env.ANTHROPIC_API_KEY?.trim()
    : id === "openrouter"
      ? env.OPENROUTER_API_KEY?.trim()
      : "") || null

/** Whose key it is, and for which server. The path behind the server's name may be corrected without a new key. */
const ownerOf = ({ userId }: Viewer, endpoint: string): string =>
  `${userId} ${new URL(endpoint).origin}`

interface ProviderReady extends Provider {
  shown: KeyShown
  /** Never leaves the server. */
  key: string | null
}
export interface Agent {
  used: ProviderId
  providers: Record<ProviderId, ProviderReady>
}

export async function readAgent({
  store,
  viewer,
  env,
}: ProviderTools): Promise<Agent> {
  const { value: saved } = await documentOf(viewer).load(store)
  const providers = Object.fromEntries(
    PROVIDER_IDS.map((id): [ProviderId, ProviderReady] => {
      const { key: sealed, ...provider } = saved?.providers[id] ?? AT_FIRST[id]
      const opened =
        sealed && openKey(sealed, ownerOf(viewer, provider.endpoint), env)
      const key = opened ?? (sealed ? null : keyOfServer(env, id))
      return [
        id,
        {
          ...provider,
          key,
          shown: {
            state: opened
              ? "saved"
              : sealed
                ? "unreadable"
                : key
                  ? "environment"
                  : "none",
            savedTs: sealed?.savedTs ?? null,
          },
        },
      ]
    })
  ) as Record<ProviderId, ProviderReady>
  return {
    used:
      saved?.used ??
      // Without a choice: Anthropic, unless only OpenRouter has a key.
      (providers.anthropic.key === null && providers.openrouter.key !== null
        ? "openrouter"
        : "anthropic"),
    providers,
  }
}

const LIST_MS = 60 * 60_000
/** A list that could not be read is asked for again soon. */
const RETRY_MS = 60_000
const LIST_SILENCE_MS = 5_000

interface Claudes {
  claudes: readonly Claude[]
  isLive: boolean
}
/** Kept between requests, for the key that was used last. */
let kept: { key: string; until: number; list: Promise<Claudes> } | null = null

/** Anthropic's models, asked for once an hour. Never rejects. */
async function claudesOf(
  { providers }: Agent,
  { now, fetch }: ProviderTools
): Promise<Claudes> {
  const { key, endpoint } = providers.anthropic
  const inCode: Claudes = { claudes: KNOWN_CLAUDES, isLive: false }
  if (key === null) return inCode
  if (kept?.key === key && now() < kept.until) return kept.list
  const list = listClaudes({
    key,
    endpoint,
    silenceMs: LIST_SILENCE_MS,
    ...(fetch && { fetch }),
  }).then(
    (claudes): Claudes =>
      claudes.length > 0 ? { claudes, isLive: true } : inCode,
    () => inCode
  )
  const mine = { key, until: now() + LIST_MS, list }
  kept = mine
  if (!(await list).isLive) mine.until = now() + RETRY_MS
  return list
}

/** For the settings page and the panel. No key, and no part of one. */
export async function showAgent(
  tools: ProviderTools
): Promise<AgentSettingsShown> {
  const agent = await readAgent(tools)
  const { claudes, isLive } = await claudesOf(agent, tools)
  const shown = (id: ProviderId) => {
    const { api, endpoint, model, effort, shown: key } = agent.providers[id]
    return { api, endpoint, model, effort, key }
  }
  return {
    used: agent.used,
    providers: {
      anthropic: shown("anthropic"),
      openrouter: shown("openrouter"),
      other: shown("other"),
    },
    claudes: [...claudes],
    isLive,
    lacks: missingForAgent(tools.env),
  }
}

/** What the owner picked for one message. */
export interface Choice {
  model?: string
  effort?: Effort
}

/**
 * How to reach the model that answers. A choice for one message counts at Anthropic alone,
 * where every model and its efforts are known. Any other provider has its one model.
 */
export async function connectAgent(
  tools: ProviderTools,
  choice: Choice = {}
): Promise<Answer<Connection>> {
  const agent = await readAgent(tools)
  const { key, shown, ...provider } = agent.providers[agent.used]
  if (key === null)
    return no(
      503,
      "agent_off",
      shown.state === "unreadable"
        ? "The saved key of the agent can no longer be opened, because a secret of this server has changed. Enter it again in the settings, under Agent."
        : "The agent has no key yet. Enter one in the settings, under Agent."
    )
  const rest = { key, ...(tools.fetch && { fetch: tools.fetch }) }
  if (!isAnthropic(provider)) return yes({ provider, ...rest })
  const { claudes } = await claudesOf(agent, tools)
  const claude = claudeFor(choice.model ?? provider.model, claudes)
  const effort = effortFor(claude, choice.effort ?? provider.effort)
  return yes({
    provider: { ...provider, model: claude.id, effort },
    thinks: claude.thinks,
    ...rest,
  })
}

/**
 * The model of the settings as Stella's own program names it, for a coding session. Null for a
 * provider that it does not know. The key is the server's own (`apps/stella/README.md`).
 */
export async function modelForCoding(
  tools: ProviderTools
): Promise<Pick<Provider, "model" | "effort"> | null> {
  const agent = await readAgent(tools)
  const provider = agent.providers[agent.used]
  if (agent.used === "openrouter")
    return { model: `openrouter/${provider.model}`, effort: provider.effort }
  if (!isAnthropic(provider)) return null
  const { claudes } = await claudesOf(agent, tools)
  const claude = claudeFor(provider.model, claudes)
  return {
    model: `anthropic/${claude.id}`,
    effort: effortFor(claude, provider.effort),
  }
}

export type Saving = Omit<Extract<AgentSettingsAsked, { kind: "save" }>, "kind">

/** Saves one provider and makes it the one that answers. Taking a key away changes nothing about who answers. */
export async function saveProvider(
  { store, viewer, env, now }: ProviderTools,
  { id, api, endpoint, model, effort, key }: Saving
): Promise<Answer<null>> {
  const isFixed = id !== "other"
  const where = isFixed ? AT_FIRST[id] : readEndpoint(api, endpoint)
  if ("problem" in where) return no(400, "bad_endpoint", where.problem)
  const provider: Provider = {
    api: isFixed ? AT_FIRST[id].api : api,
    endpoint: where.endpoint,
    model: model.trim(),
    effort,
  }
  if (!isModelName(provider.model))
    return no(
      400,
      "bad_model",
      "Enter the name of the model as the provider writes it, without spaces."
    )
  const owner = ownerOf(viewer, provider.endpoint)
  let sealed: SealedKey | null = null
  if (typeof key === "string") {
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
  let problem: Answer<never> | null = null
  await updateDocument(
    store,
    documentOf(viewer),
    (saved): SavedAgent | null => {
      problem = null
      if (key === undefined) {
        const before = saved?.providers[id]
        const isSame =
          before?.key && ownerOf(viewer, before.endpoint) === owner
            ? openKey(before.key, owner, env) !== null
            : false
        sealed = isSame ? (before?.key ?? null) : null
        if (!sealed && keyOfServer(env, id) === null) {
          problem = no(
            400,
            "no_key",
            before?.key
              ? "Enter the key again. The saved one is for another address, or it can no longer be opened."
              : "Enter the key of this provider."
          )
          return null
        }
      }
      return {
        version: 1,
        used: key === null ? (saved?.used ?? id) : id,
        providers: { ...saved?.providers, [id]: { ...provider, key: sealed } },
      }
    }
  )
  return problem ?? yes(null)
}

/** What an agent asks to change, as a whole provider. Its key has to be there already. */
export async function agentWith(
  {
    provider: id,
    model,
    effort,
  }: {
    provider?: ProviderId | undefined
    model?: string | undefined
    effort?: Effort | null | undefined
  },
  tools: ProviderTools
): Promise<Answer<Saving>> {
  const agent = await readAgent(tools)
  const wanted = id ?? agent.used
  const { api, endpoint, key, ...now } = agent.providers[wanted]
  if (key === null)
    return no(
      409,
      "no_key",
      `${PROVIDER_NAMES[wanted]} has no key here. The owner enters one in the settings, under Agent.`
    )
  return yes({
    id: wanted,
    api,
    endpoint,
    model: model ?? now.model,
    effort: effort === undefined ? now.effort : effort,
  })
}

const TEST_MS = 45_000

/** Asks the model for one word, with a tool beside it, because the agent is of no use to a model that knows none. */
export async function testAgent(
  tools: ProviderTools
): Promise<Answer<TestShown>> {
  const connected = await connectAgent(tools)
  if (!connected.ok) return connected
  const { provider } = connected.value
  const signal = AbortSignal.timeout(TEST_MS)
  try {
    await askModel(connected.value)(
      {
        messages: [
          { role: "system", content: "This is a test of the connection." },
          { role: "user", content: "Answer with the one word: ready" },
        ],
        tools: [
          {
            name: "say_ready",
            description: "Not needed for this test.",
            input_schema: { type: "object", properties: {} },
          },
        ],
        max_output_tokens: 2_000,
      },
      { text: () => undefined, signal }
    )
    return yes({ works: true, text: `It works. ${provider.model} answered.` })
  } catch (error) {
    if (error instanceof ModelError)
      return yes({ works: false, text: problemWords(error, provider) })
    if (!signal.aborted) throw error
    return yes({
      works: false,
      text: `${provider.model} did not answer within ${TEST_MS / 1_000} seconds. Try again.`,
    })
  }
}
