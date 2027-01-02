/**
 * The models over variables in the document store (`@ktrader/db/model-files`): what
 * `variable_model_save`, `variable_model_read` and `variable_models_list` do. Nothing here
 * knows a bot.
 */
import { modelHash, parseModel } from "@ktrader/core/models/model"
import type { VariableModel } from "@ktrader/core/models/model"
import {
  listModelFiles,
  type ModelFileProblem,
  readModelFile,
  saveModelFile,
} from "@ktrader/db/model-files"

import type { Answer } from "../http"
import { type Changes, no, type Readers, yes } from "./handler"
import { at } from "./plain"

const REFUSALS: Record<ModelFileProblem, [number, string]> = {
  missing: [404, "no_model"],
  damaged: [500, "damaged_model"],
  unreadable: [409, "unreadable_model"],
}

const checked = (document: unknown): Answer<VariableModel> => {
  const parsed = parseModel(document)
  return parsed.ok
    ? yes(parsed.model)
    : no(
        400,
        "bad_model",
        `This is no model that can be read again, so it was not saved. Correct each field and send all of it:\n${parsed.problems.map(({ field, message }) => `model.${field}: ${message}`).join("\n")}`
      )
}

const taken = (hash: string): Answer<never> =>
  no(
    409,
    "model_name_taken",
    `Something else is stored as the model ${hash}, so nothing was written. variable_model_read {"hash":"${hash}"} says what is wrong with it.`
  )

const baseInWords = (base: VariableModel["base"]): string =>
  "column" in base ? base.column : `our own odds (${base.pricing})`

export const variableModelChanges: Pick<Changes, "variable_model_save"> = {
  variable_model_save: {
    async prepare({ model: sent }, { tools }) {
      const model = checked(sent)
      if (!model.ok) return model
      const hash = modelHash(model.value)
      const there = await readModelFile(tools.store, hash)
      if (!there.ok && there.problem !== "missing") return taken(hash)
      const { asset, base, form } = model.value
      // Nothing here may move between the two looks of `carry.ts`, such as "saved already".
      return yes({
        summary: `Save the model ${hash}. No bot is changed.`,
        details: [
          { label: "asset", value: asset },
          { label: "base", value: baseInWords(base) },
          { label: "inputs", value: String(form.inputs.length) },
        ],
      })
    },
    async run({ model: sent }, { tools }) {
      const model = checked(sent)
      if (!model.ok) return model
      const answer = await saveModelFile(tools.store, model.value, tools.now())
      if (!answer.saved) return taken(answer.hash)
      return yes(
        answer.added
          ? `Saved the model ${answer.hash}.`
          : `The model ${answer.hash} is saved already, so nothing was changed.`
      )
    },
    next: (_, done) =>
      `variable_model_read {"hash":"${/[0-9a-f]{64}/.exec(done)?.[0] ?? ""}"} shows it.`,
  },
}

export const variableModelReaders: Pick<
  Readers,
  "variable_model_read" | "variable_models_list"
> = {
  async variable_model_read({ hash }, { tools }) {
    const read = await readModelFile(tools.store, hash)
    if (read.ok) return yes({ hash, model: read.model })
    return no(...REFUSALS[read.problem], read.message)
  },
  async variable_models_list({ after, most }, { tools }) {
    const { models, total, next } = await listModelFiles(tools.store, {
      after,
      most,
    })
    return yes({
      models: models.map(({ savedTs, ...one }) => ({
        ...one,
        saved: at(savedTs),
      })),
      total,
      next,
    })
  },
}
