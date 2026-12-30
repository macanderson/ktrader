/**
 * What a capability is: one thing the backend can do, said once. The agent's tool,
 * the MCP tool, the CLI command and the HTTP address all come from this and share
 * its name. What it does is bound to it in `apps/web/server/capabilities/handlers.ts`.
 */
import { z } from "zod"

/** What an account has to include. The same names as `Access` in `apps/web/app/owner.ts`. */
export type Needs =
  "live" | "journal" | "backtest" | "practice_bot" | "signed_in"

/**
 * - `read` changes nothing.
 * - `run` adds to a record and touches no money, no bot and nothing that is there.
 * - `approve` changes something. Nobody but the owner lets it happen, each time anew,
 *   in the web app. Calling it only asks: see `approval.ts`.
 *
 * Whatever has to do with money or a bot is `approve`. `registry.test.ts` holds the list.
 */
export type Effect = "read" | "run" | "approve"

export interface Capability<
  Input extends z.ZodType = z.ZodType,
  Does extends Effect = Effect,
> {
  /** A few words for a person: a line of what the agent did, or the title of what it asks. */
  title: string
  /** For the model and for `ktrader help`: what it answers, and when to use it. */
  description: string
  needs: Needs
  effect: Does
  input: Input
  /**
   * For `approve` only: words beside those of the title that the owner may use to say
   * yes to this and to nothing else. See `yes.ts`.
   */
  saidAs?: readonly string[]
}

export const capability = <Input extends z.ZodType, Does extends Effect>(
  one: Capability<Input, Does>
): Capability<Input, Does> => one

/** One capability as it is listed to a program: plain JSON. */
export interface Listed {
  name: string
  title: string
  description: string
  effect: Effect
  /** JSON Schema of the input. */
  input: Record<string, unknown>
}

export function listed(name: string, one: Capability): Listed {
  const { $schema: _, ...input } = z.toJSONSchema(one.input, { io: "input" })
  return {
    name,
    title: one.title,
    description: one.description,
    effect: one.effect,
    input,
  }
}

/** What is wrong with an input, one line for each problem. */
export const inputProblems = (error: z.ZodError): string =>
  error.issues
    .map(({ path, message }) =>
      path.length === 0 ? message : `${path.join(".")}: ${message}`
    )
    .join("\n")
