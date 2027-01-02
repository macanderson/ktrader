/**
 * The models over variables for agents (`@ktrader/core/models/model`): saved once under the hash of
 * their content, read and listed. `apps/web/server/capabilities/variable-models.ts` does the work.
 * None of them starts anything or changes a bot.
 */
import { z } from "zod"

import { capability } from "./capability"

/**
 * Characters of a model as JSON. Twice what a line on both numbers of every variable takes
 * (about 250 columns, 85,000 characters). Every save stays whole in the log of changes, which is
 * rewritten at each change, and a request ends at `MOST_CAPABILITY_BYTES` of the web app.
 */
export const MOST_MODEL_CHARACTERS = 200_000

const hash = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "A hash is 64 characters of 0 to 9 and a to f.")

export const variableModelCapabilities = {
  variable_model_save: capability({
    title: "Save a model over variables",
    description:
      "Saves a model over variables under the SHA-256 of its content and answers with that hash. It starts nothing and changes no bot. A saved model never changes: another one has another hash. The same model again changes nothing. model: schemaVersion 1, registry (id, variables, columns), asset (the series it was fitted on), base ({column} or {pricing}) and form (kind line, intercept, inputs), as packages/core/src/models/model.ts holds it. A model that does not add up is refused with every bad field by name. At most 200,000 characters.",
    needs: "system",
    effect: "record",
    input: z.strictObject({
      model: z
        .record(z.string(), z.unknown())
        .refine(
          (model) => JSON.stringify(model).length <= MOST_MODEL_CHARACTERS,
          `A model has at most ${MOST_MODEL_CHARACTERS.toLocaleString("en-US")} characters. Leave out columns of the registry that no input and no base reads.`
        ),
    }),
  }),
  variable_model_read: capability({
    title: "Read a model over variables",
    description:
      "The saved model with this hash, whole. It is refused as no_model when none was saved under it, damaged_model when what is stored is not what was saved, and unreadable_model when it is whole and this version of ktrader takes no such model. A large model is cut off in the chat: the command line gets all of it.",
    needs: "system",
    effect: "read",
    input: z.strictObject({ hash }),
  }),
  variable_models_list: capability({
    title: "List models over variables",
    description:
      "The saved models in the order of their hashes: of each the hash, the asset it was fitted on, its base, how many inputs it has and when it was first saved (null: not written down). One that cannot be read is listed with its problem. total counts all, and next is what to send as after for the rest, null when there is none.",
    needs: "system",
    effect: "read",
    input: z.strictObject({
      after: hash.optional().describe("The next of the answer before."),
      most: z.int().min(1).max(200).default(50).describe("How many at once."),
    }),
  }),
} as const
