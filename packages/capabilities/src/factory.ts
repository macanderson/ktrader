/**
 * The factory for agents: its ledger of ideas, tests and results, and the tickets of its loop (docs/factory.md).
 * A worker calls `factory_take`, reads its ticket with `factory_read`, does the work, and gives back the form of the ticket
 * with `factory_report`: code makes the rows of it. None of them touches a bot.
 */
import {
  LINK_WORDS,
  LEDGER_KINDS,
  LONGEST_ID,
  TICKET_JOBS,
} from "@ktrader/core/factory/ledger"
import { WORKER_KINDS } from "@ktrader/core/factory/workers"
import { z } from "zod"

import { capability } from "./capability"
import { why } from "./why"

const id = z.string().regex(/^\S+$/).max(LONGEST_ID.made)
const ids = z.array(id).max(1_000)
const money = z.int().min(0).max(Number.MAX_SAFE_INTEGER)
const limit = (what: string) =>
  money.nullable().optional().describe(`${what} null is no limit.`)
const cost = money
  .nullable()
  .describe(
    "What it cost in millionths of a dollar. null when you do not know: the whole run then counts as the dearest of its kind. Never write 0 for it."
  )
const usage = money
  .nullable()
  .describe("Tokens of models, null in the same way.")

/** What an agent may write row by row. Tickets have calls of their own, and what the judge said comes in as its lines. */
const WRITTEN = ["idea", "scan", "plant", "lesson"] as const

export const factoryCapabilities = {
  factory_read: capability({
    title: "Read the factory",
    description:
      "The factory that looks for strategies: whether it is on, what is wrong with it, what was spent against its limits, its open tickets, which workers asked lately, which readings the judge owes, and how many ideas, tests and results there are in each state. With id: every row of that one thing, the oldest first, and its links: what it came from, what tested or killed it and what rests on it. Of an open ticket also work: your role in it, the task, what you may know, the form of the answer as JSON Schema and what you may spend. Whoever has a ticket for new ideas or a critique reads that one alone until it is reported. With kind, state or text: the newest row of each thing that fits, the newest first. Look for the key of an idea with text before you write it down. Costs are in millionths of a dollar. docs/factory.md has what each kind holds.",
    needs: "system",
    effect: "read",
    input: z.strictObject({
      id: id.optional().describe("One thing with its history and its links."),
      kind: z.enum(LEDGER_KINDS).optional(),
      state: z.string().trim().min(1).max(40).optional(),
      text: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .optional()
        .describe(
          "Only things with these words in them. Capitals make no difference."
        ),
      most: z.int().min(1).max(200).default(20).describe("How many of a list."),
    }),
  }),
  factory_set: capability({
    title: "Set up the factory",
    description:
      "Switches the loop of the factory on or off, and sets how many tickets that need a model may be out at once (workers) and what may be spent. Off, no ticket goes out, and work that is out goes on until it reports. What is left out stays as it is. When a limit is near, only repairs and the judge go on. It changes no bot.",
    needs: "system",
    effect: "setting",
    input: z.strictObject({
      ...why,
      isOn: z.boolean().optional(),
      workers: z
        .int()
        .min(0)
        .max(1_000)
        .optional()
        .describe(
          "With 0, tests and the judge go on and nothing that needs a model does."
        ),
      budget: z
        .strictObject({
          dayCost: limit("Millionths of a dollar in a UTC day."),
          monthCost: limit("Millionths of a dollar in a UTC month."),
          dayUsage: limit("Tokens in a UTC day."),
          monthUsage: limit("Tokens in a UTC month."),
        })
        .optional(),
    }),
  }),
  factory_take: capability({
    title: "Take a ticket of the factory",
    description:
      "Gives you the next piece of work: its id and what to do. Read it with factory_read and its id first. It is yours for 15 minutes, and each factory_report with how working gives you 15 more. Otherwise somebody else gets it. Repairs come first, then the judge, a test that was begun, the best new idea, critiques, lessons, and new ideas last. Nobody is the critic of an idea of their own, so each worker needs a name of its own (KTRADER_AGENT). When nothing may go out it is refused and says why: ask again in a few minutes.",
    needs: "system",
    effect: "record",
    input: z.strictObject({
      jobs: z
        .array(z.enum(TICKET_JOBS))
        .min(1)
        .optional()
        .describe("What you want to do. Left out, all that your kind can."),
      kind: z
        .enum(WORKER_KINDS)
        .default("session")
        .describe(
          "What you are: a coding session, the shepherd, a session of Stella, or lab for a program without a model."
        ),
    }),
  }),
  factory_report: capability({
    title: "Report on a ticket of the factory",
    description:
      "Says how it goes with a ticket that you took. working keeps it for another 15 minutes. failed gives it back with what went wrong, and after three times in a row it rests until it is repaired. done ends it, with answer in the form that factory_read gives for the ticket: code writes the rows, and an answer that does not fit counts as a failure. The judge has no form: write its lines with factory_write first, or the ticket is not taken as done. Every call says what was spent since the last one.",
    needs: "system",
    effect: "record",
    input: z
      .strictObject({
        id: id.describe("The ticket."),
        how: z.enum(["working", "done", "failed"]),
        error: z
          .string()
          .trim()
          .min(1)
          .max(4_000)
          .optional()
          .describe("For failed: what went wrong, for whoever repairs it."),
        cost,
        usage,
        answer: z
          .unknown()
          .optional()
          .describe("For done: what came of it, in the form of the ticket."),
        made: ids
          .optional()
          .describe(
            "Ids of the rows that you wrote for it. They are linked to it."
          ),
      })
      .refine(({ how, error }) => how !== "failed" || error !== undefined, {
        path: ["error"],
        message: "Say what went wrong, for whoever repairs it.",
      }),
  }),
  factory_write: capability({
    title: "Write into the ledger of the factory",
    description:
      "Adds rows to the ledger of the factory. All of them or none. rows: ideas, scans, checks with plants and lessons. A change of a thing is one more row with the next rev, and it is refused when somebody else changed it meanwhile. lines: what the judge wrote, as it wrote it. They may come in again, and each is kept once. What a line says of its run alone is left in the judge's own ledger. Nothing that was written is ever changed or removed. docs/factory.md says what each kind holds and its states.",
    needs: "system",
    effect: "record",
    input: z
      .strictObject({
        rows: z
          .array(
            z.strictObject({
              id: id
                .max(LONGEST_ID.given)
                .describe(
                  "Out of the work, so that the same work gives the same one. Words such as test: and judge: in front are for the loop."
                ),
              rev: z.int().min(1).describe("1 for a new thing."),
              kind: z.enum(WRITTEN),
              state: z.string().min(1).max(40),
              body: z.record(z.string(), z.unknown()),
              cost: cost.describe(
                "Millionths of a dollar that no ticket pays for. 0 when you tell it with factory_report. null when nobody knows."
              ),
              usage: usage.describe("Tokens of models, in the same way."),
            })
          )
          .min(1)
          .max(500)
          .optional(),
        lines: z
          .array(z.record(z.string(), z.unknown()))
          .min(1)
          .max(500)
          .optional()
          .describe("Lines of the ledger of the judge."),
        links: z
          .array(
            z.strictObject({
              from: id.describe("One of the rows of this call."),
              to: id.describe(
                "A row that is there, or an address of a run, a capture or a tape."
              ),
              how: z.enum(LINK_WORDS),
            })
          )
          .max(1_000)
          .optional()
          .describe(
            "For a program that knows them. Never guess one. The rows that a lesson comes from are linked by themselves."
          ),
      })
      .refine(
        ({ rows, lines, links }) =>
          (rows === undefined) !== (lines === undefined) &&
          (rows !== undefined || links === undefined),
        "Give either rows, with or without links, or lines."
      ),
  }),
} as const
