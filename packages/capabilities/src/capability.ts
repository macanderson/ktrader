/**
 * What a capability is: one thing the backend can do, said once. The agent's tool,
 * the MCP tool, the CLI command and the HTTP address all come from this and share
 * its name. What it does is bound to it in `apps/web/server/capabilities/handlers.ts`.
 */
import type { CapabilityEffect } from "@ktrader/core/platform/capability"
import { z } from "zod"

/** What an account has to include. The same names as `Access` in `apps/web/app/owner.ts`. */
export type Needs =
  | "live"
  | "journal"
  | "backtest"
  | "practice_bot"
  /** What the super user shared, for everybody but the super user. */
  | "shared_strategies"
  | "signed_in"
  /** The super user alone. It is neither listed to a member's agent nor accepted from it. */
  | "system"

/** The effects that change nothing that is already there. Every other one is a change. */
const NO_CHANGE = ["ask", "read", "study"] as const
export type Changing = Exclude<CapabilityEffect, (typeof NO_CHANGE)[number]>

export const changes = (effect: CapabilityEffect): effect is Changing =>
  !(NO_CHANGE as readonly CapabilityEffect[]).includes(effect)

/**
 * One capability with its input. `callProblem` in `@ktrader/core/platform/capability`
 * decides who may use it, by its effect.
 */
export interface CapabilityContract<
  Input extends z.ZodType = z.ZodType,
  Does extends CapabilityEffect = CapabilityEffect,
> {
  /** A few words for a person: a line of what the agent did. */
  title: string
  /** For the model and for `ktrader help`: what it answers, and when to use it. */
  description: string
  needs: Needs
  effect: Does
  input: Input
  /**
   * The bots that it acts on, when its input has no field `bot` to name one: the old bot on
   * paper, or several at once. Ask `botOf` and not this.
   */
  actsOn?: "paper" | "several"
}

/**
 * Which bot a call acts on: the one that its input names in `bot`, the old one on paper, or
 * several at once. Null when it is about no bot.
 */
export type ActsOn = "named" | "paper" | "several" | null
export const botOf = ({
  input,
  actsOn,
}: Pick<CapabilityContract, "input" | "actsOn">): ActsOn =>
  input instanceof z.ZodObject && "bot" in input.shape
    ? "named"
    : (actsOn ?? null)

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
  /** Which bot a call acts on. */
  actsOn: ActsOn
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
    actsOn: botOf(one),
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
