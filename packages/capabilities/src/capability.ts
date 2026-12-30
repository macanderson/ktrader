/**
 * What a capability is: one thing the backend can do, said once. The agent's tool,
 * the MCP tool, the CLI command and the HTTP address all come from this and share
 * its name. What it does is bound to it in `apps/web/server/capabilities/handlers.ts`.
 */
import {
  type CapabilityEffect,
  PERSON_ONLY,
} from "@ktrader/core/platform/capability"
import { z } from "zod"

/** What an account has to include. The same names as `Access` in `apps/web/app/owner.ts`. */
export type Needs =
  "live" | "journal" | "backtest" | "practice_bot" | "signed_in"

/** The effects that change nothing that is already there. Every other one is a change. */
const NO_CHANGE = ["ask", "read", "study"] as const
export type Changing = Exclude<CapabilityEffect, (typeof NO_CHANGE)[number]>

export const changes = (effect: CapabilityEffect): effect is Changing =>
  !(NO_CHANGE as readonly CapabilityEffect[]).includes(effect)

/**
 * The changes that an agent can only ask for: permissions, money that leaves, and what was
 * recorded. The owner answers each one in the web app: see `approval.ts`. An agent makes
 * every other change itself, at once: starts and stops, strategies and settings.
 */
export type Asking = (typeof PERSON_ONLY)[number]

export const asksFirst = (effect: CapabilityEffect): effect is Asking =>
  (PERSON_ONLY as readonly CapabilityEffect[]).includes(effect)

/**
 * One capability with its input. `callProblem` in `@ktrader/core/platform/capability`
 * decides who may use it, by its effect.
 */
export interface CapabilityContract<
  Input extends z.ZodType = z.ZodType,
  Does extends CapabilityEffect = CapabilityEffect,
> {
  /** A few words for a person: a line of what the agent did, or the title of what it asks. */
  title: string
  /** For the model and for `ktrader help`: what it answers, and when to use it. */
  description: string
  needs: Needs
  effect: Does
  input: Input
  /**
   * For one that asks first: words beside those of the title that the owner may use to say
   * yes to this and to nothing else. See `yes.ts`.
   */
  saidAs?: readonly string[]
}

export const capability = <
  Input extends z.ZodType,
  Does extends CapabilityEffect,
>(
  one: CapabilityContract<Input, Does>
): CapabilityContract<Input, Does> => one

/** One capability as it is listed to a program: plain JSON. */
export interface Listed {
  name: string
  title: string
  description: string
  effect: CapabilityEffect
  /** True when it only writes down a request, and the owner decides in the web app. */
  asksFirst: boolean
  /** JSON Schema of the input. */
  input: Record<string, unknown>
}

export function listed(name: string, one: CapabilityContract): Listed {
  const { $schema: _, ...input } = z.toJSONSchema(one.input, { io: "input" })
  return {
    name,
    title: one.title,
    description: one.description,
    effect: one.effect,
    asksFirst: asksFirst(one.effect),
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
