/** What the agent needs to run, from the server's environment variables. No value ever leaves this side. */
import {
  type Candidate,
  CANDIDATES,
  parseCandidates,
} from "@ktrader/agent/models"

export interface AgentSettings {
  openRouterKey: string
  stellaUrl: string
  stellaToken: string
  candidates: readonly Candidate[]
  /** The most that one message may cost. */
  limitUsd: number
}

const NEEDED = ["OPENROUTER_API_KEY", "STELLA_URL", "STELLA_TOKEN"] as const
const DEFAULT_LIMIT_USD = 0.5
const MOST_LIMIT_USD = 20

type Env = Readonly<Record<string, string | undefined>>

/** The names of the settings that are missing. Empty when the agent can run. */
export const missingForAgent = (env: Env): string[] =>
  NEEDED.filter((name) => !env[name]?.trim())

/** The settings, or a sentence that says what is wrong with them. */
export function agentSettings(
  env: Env
): { ok: true; settings: AgentSettings } | { ok: false; problem: string } {
  const missing = missingForAgent(env)
  if (missing.length > 0)
    return {
      ok: false,
      problem: `The agent is switched off here. Set ${missing.join(", ")}, then deploy again.`,
    }
  const listed = env.AGENT_MODELS?.trim()
  const candidates = listed ? parseCandidates(listed) : CANDIDATES
  if (candidates === null)
    return {
      ok: false,
      problem:
        'AGENT_MODELS cannot be read. Write it like "maker/model:1, maker/other:2", then deploy again.',
    }
  const limit = env.AGENT_TURN_LIMIT_USD?.trim()
  const limitUsd = limit ? Number(limit) : DEFAULT_LIMIT_USD
  if (!(limitUsd > 0 && limitUsd <= MOST_LIMIT_USD))
    return {
      ok: false,
      problem: `AGENT_TURN_LIMIT_USD has to be a number of dollars up to ${MOST_LIMIT_USD}.`,
    }
  return {
    ok: true,
    settings: {
      openRouterKey: env.OPENROUTER_API_KEY?.trim() ?? "",
      stellaUrl: env.STELLA_URL?.trim() ?? "",
      stellaToken: env.STELLA_TOKEN?.trim() ?? "",
      candidates,
      limitUsd,
    },
  }
}
