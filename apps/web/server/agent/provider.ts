/**
 * Which models answer for the agent, in which order, and how to reach them. The keys and
 * what goes with each are in `credentials.ts`.
 *
 * When a provider refuses a key, as it does once the credit is used up, `askersOf` writes that
 * down in `agent/<account>/refusals.json`, for the settings page. The key stays in its place and
 * is asked again with the next turn, so one that has credit again is back in use by itself.
 */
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
  type Effort,
  isAnthropic,
  type Provider,
} from "@ktrader/agent/provider"
import { type ModelAsker, problemWords } from "@ktrader/agent/turn"
import type { Viewer } from "@ktrader/db"
import { tenantFolder } from "@ktrader/db/tenant-documents"
import { isMoment, isText, recordOf, shape } from "@ktrader/db/check"
import { jsonDocument, updateDocument } from "@ktrader/db/documents"

import type {
  AgentSettingsShown,
  RefusalShown,
  TestShown,
} from "../../lib/agent/provider"
import { no, yes } from "../capabilities/handler"
import type { Answer } from "../http"
import { logError } from "../log"

import {
  type Credential,
  type CredentialTools,
  readCredentials,
} from "./credentials"
import { missingForAgent } from "./settings"

export interface ProviderTools extends CredentialTools {
  fetch?: typeof fetch
}

/** The last time each key was refused, by its id. One that answered since is not in it. */
const isRefusals = recordOf(shape<RefusalShown>({ ts: isMoment, text: isText }))
const refusalsOf = (viewer: Viewer) =>
  jsonDocument(`${tenantFolder("agent", viewer)}refusals.json`, (saved) =>
    isRefusals(saved) ? saved : null
  )

const LIST_MS = 60 * 60_000
/** A list that could not be read is asked for again soon. */
const RETRY_MS = 60_000
const LIST_SILENCE_MS = 5_000

interface Claudes {
  claudes: readonly Claude[]
  isLive: boolean
}
const IN_CODE: Claudes = { claudes: KNOWN_CLAUDES, isLive: false }
/** Kept between requests, by key. */
const kept = new Map<string, { until: number; list: Promise<Claudes> }>()

/** The models that a key of Anthropic opens, asked for once an hour. Never rejects. */
async function claudesOf(
  { key, endpoint }: Pick<Credential, "key" | "endpoint">,
  { now, fetch }: ProviderTools
): Promise<Claudes> {
  if (key === null) return IN_CODE
  for (const [one, { until }] of kept) if (now() >= until) kept.delete(one)
  const known = kept.get(key)
  if (known) return known.list
  const list = listClaudes({
    key,
    endpoint,
    silenceMs: LIST_SILENCE_MS,
    ...(fetch && { fetch }),
  }).then(
    (claudes): Claudes =>
      claudes.length > 0 ? { claudes, isLive: true } : IN_CODE,
    () => IN_CODE
  )
  const mine = { until: now() + LIST_MS, list }
  kept.set(key, mine)
  if (!(await list).isLive) mine.until = now() + RETRY_MS
  return list
}

/** For the settings page and the panel. No key, and no part of one. */
export async function showAgent(
  tools: ProviderTools
): Promise<AgentSettingsShown> {
  const [credentials, { value: refusals }] = await Promise.all([
    readCredentials(tools),
    refusalsOf(tools.viewer).load(tools.store),
  ])
  const lists = await Promise.all(
    credentials
      .filter((one) => one.key !== null && isAnthropic(one))
      .map((one) => claudesOf(one, tools))
  )
  const { claudes, isLive } = lists.find((one) => one.isLive) ?? IN_CODE
  return {
    credentials: credentials.map(
      ({ id, name, of, api, endpoint, model, effort, shown }) => ({
        ...{ id, name, provider: of, api, endpoint, model, effort },
        key: shown,
        refused: refusals?.[id] ?? null,
      })
    ),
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

/** A connection, and the id of the key that it goes through. */
export interface Connected extends Connection {
  id: string
}

/** With the real model behind "newest:opus" and an effort that it takes. */
async function connect(
  { id, key, api, endpoint, model, effort }: Credential & { key: string },
  tools: ProviderTools,
  choice: Choice
): Promise<Connected> {
  const provider: Provider = { api, endpoint, model, effort }
  const rest = { id, key, ...(tools.fetch && { fetch: tools.fetch }) }
  if (!isAnthropic(provider)) return { provider, ...rest }
  const { claudes } = await claudesOf({ key, endpoint }, tools)
  const claude = claudeFor(choice.model ?? model, claudes)
  return {
    provider: {
      ...provider,
      model: claude.id,
      effort: effortFor(claude, choice.effort ?? effort),
    },
    thinks: claude.thinks,
    ...rest,
  }
}

const hasKey = (one: Credential): one is Credential & { key: string } =>
  one.key !== null

/**
 * How to reach the models that can answer, the first one first. A choice for one message counts
 * at Anthropic alone, where every model and its efforts are known. Any other key has its one model.
 */
export async function connectAgent(
  tools: ProviderTools,
  choice: Choice = {}
): Promise<Answer<readonly [Connected, ...Connected[]]>> {
  const credentials = await readCredentials(tools)
  const [first, ...others] = await Promise.all(
    credentials.filter(hasKey).map((one) => connect(one, tools, choice))
  )
  if (first) return yes([first, ...others])
  return no(
    503,
    "agent_off",
    credentials.length > 0
      ? "The saved key of the agent can no longer be opened, because a secret of this server has changed. Enter it again in the settings, under Agent."
      : "The agent has no key yet. Enter one in the settings, under Agent."
  )
}

/** Writes down that a key was refused, or that it answers again. What fails here does not stop the answer. */
async function note(
  { store, viewer }: ProviderTools,
  id: string,
  refused: RefusalShown | null
): Promise<void> {
  try {
    await updateDocument(store, refusalsOf(viewer), (saved) => {
      const { [id]: before, ...others } = saved ?? {}
      if (refused) return { ...others, [id]: refused }
      return before ? others : null
    })
  } catch (error) {
    logError("writing down whether a key of the agent was refused", error)
  }
}

/** Asks through one connection, and keeps what becomes of its key. */
function askerOf(connected: Connected, tools: ProviderTools): ModelAsker {
  const { id, provider } = connected
  const ask = askModel(connected)
  let isNoted = false
  return {
    provider,
    async ask(request, on) {
      try {
        const answer = await ask(request, on)
        if (!isNoted) await note(tools, id, null)
        isNoted = true
        return answer
      } catch (error) {
        if (error instanceof ModelError && error.kind === "key")
          await note(tools, id, { ts: tools.now(), text: error.message })
        throw error
      }
    },
  }
}

/** Made anew for each turn: each keeps the thoughts of the turn. */
export const askersOf = (
  [first, ...others]: readonly [Connected, ...Connected[]],
  tools: ProviderTools
): [ModelAsker, ...ModelAsker[]] => [
  askerOf(first, tools),
  ...others.map((one) => askerOf(one, tools)),
]

/**
 * The model of the first key that Stella's own program knows, by the name that it has there, for
 * a coding session. Null when it knows none of them. What pays is a key of Stella's server
 * (`apps/stella/README.md`).
 */
export async function modelForCoding(
  tools: ProviderTools
): Promise<Pick<Provider, "model" | "effort"> | null> {
  const credentials = await readCredentials(tools)
  const first = credentials.find(
    (one) => one.of === "openrouter" || isAnthropic(one)
  )
  if (!first && credentials.length > 0) return null
  if (first?.of === "openrouter")
    return { model: `openrouter/${first.model}`, effort: first.effort }
  const { claudes } = first ? await claudesOf(first, tools) : IN_CODE
  const claude = claudeFor(first?.model ?? DEFAULT_MODEL, claudes)
  return {
    model: `anthropic/${claude.id}`,
    effort: effortFor(claude, first ? first.effort : DEFAULT_EFFORT),
  }
}

const TEST_MS = 45_000

/** Asks the model of one key for one word, with a tool beside it, because the agent is of no use to a model that knows none. */
export async function testCredential(
  tools: ProviderTools,
  id: string
): Promise<Answer<TestShown>> {
  const credential = (await readCredentials(tools)).find((one) => one.id === id)
  if (!credential || !hasKey(credential))
    return no(
      409,
      "no_key",
      "That key is not there any more, or it can no longer be opened. Load the page again."
    )
  const connected = await connect(credential, tools, {})
  const { provider, ask } = askerOf(connected, tools)
  const signal = AbortSignal.timeout(TEST_MS)
  try {
    await ask(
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
