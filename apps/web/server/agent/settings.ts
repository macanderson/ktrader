/** What the agent needs from the server's environment variables. No value ever leaves this side. The model and its key are in `provider.ts`. */

export interface AgentSettings {
  stellaUrl: string
  stellaToken: string
  /** The most that one message may cost. */
  limitUsd: number
}

const NEEDED = ["STELLA_URL", "STELLA_TOKEN"] as const
/** Opus reads all tools for about 10 cents, and a long question takes many steps after that. */
const DEFAULT_LIMIT_USD = 2

type Env = Readonly<Record<string, string | undefined>>

/** The names of the settings that are missing. */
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
      problem: `The agent is switched off here. Set ${missing.join(" and ")}, then deploy again.`,
    }
  const limit = env.AGENT_TURN_LIMIT_USD?.trim()
  const limitUsd = limit ? Number(limit) : DEFAULT_LIMIT_USD
  if (!(limitUsd > 0 && Number.isFinite(limitUsd)))
    return {
      ok: false,
      problem:
        "AGENT_TURN_LIMIT_USD has to be a number of dollars above 0, like 0.50.",
    }
  return {
    ok: true,
    settings: {
      stellaUrl: env.STELLA_URL?.trim() ?? "",
      stellaToken: env.STELLA_TOKEN?.trim() ?? "",
      limitUsd,
    },
  }
}
