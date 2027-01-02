import { MOST_MODEL_CHARACTERS } from "@ktrader/capabilities/variable-models"
import { canonicalModelText, modelHash } from "@ktrader/core/models/model"
import { EXAMPLE } from "@ktrader/core/models/testing"
import { beforeEach, describe, expect, it } from "vitest"

import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { type Asker, invoke } from "./invoke"
import { variableModelChanges } from "./variable-models"

const HASH = modelHash(EXAMPLE)
const NAME = `variables/models/${HASH}.json`

let tools: TestTools
let asker: Asker
beforeEach(() => {
  tools = testTools(OWNER, () => Promise.resolve(null))
  asker = { viewer: OWNER, tools, via: "mcp", conversation: null }
})

const done = async (name: string, input: object) => {
  const answer = await invoke(name, input, asker)
  if (!answer.ok) throw new Error(`${name}: ${answer.refusal.error}`)
  return answer.value.value as Record<string, unknown>
}
const refused = async (name: string, input: object) => {
  const answer = await invoke(name, input, asker)
  if (answer.ok) throw new Error(`${name} was not refused`)
  return answer.refusal
}

it("saves a model, shows it and lists it, and the same again changes nothing", async () => {
  expect(await done("variable_model_save", { model: EXAMPLE })).toEqual({
    done: `Saved the model ${HASH}.`,
    next: `variable_model_read {"hash":"${HASH}"} shows it.`,
  })
  expect(await done("variable_model_read", { hash: HASH })).toEqual({
    hash: HASH,
    model: EXAMPLE,
  })
  expect(await done("variable_models_list", {})).toEqual({
    models: [
      {
        hash: HASH,
        asset: EXAMPLE.asset,
        base: EXAMPLE.base,
        inputs: 3,
        saved: new Date(NOW).toISOString(),
      },
    ],
    total: 1,
    next: null,
  })
  expect(await done("variable_model_save", { model: EXAMPLE })).toMatchObject({
    done: `The model ${HASH} is saved already, so nothing was changed.`,
  })
})

describe("variable_model_save refuses", () => {
  const nothingSaved = async () =>
    expect((await tools.store.list("variables/")).documents).toEqual([])

  it("a model that does not add up, with every field", async () => {
    const model = { ...EXAMPLE, asset: "", form: { kind: "line" } }
    const { reason, error } = await refused("variable_model_save", { model })
    expect(reason).toBe("bad_model")
    expect(error).toContain("model.asset: ")
    expect(error).toContain("model.form.inputs: ")
    await nothingSaved()
  })

  it("a model beyond the most characters", async () => {
    const model = { ...EXAMPLE, asset: "x".repeat(MOST_MODEL_CHARACTERS) }
    expect(await refused("variable_model_save", { model })).toMatchObject({
      reason: "bad_input",
      error: expect.stringContaining("at most 200,000 characters") as string,
    })
    await nothingSaved()
  })

  it("to write over something else under the model's name", async () => {
    await tools.store.write(NAME, "{}")
    expect(
      await refused("variable_model_save", { model: EXAMPLE })
    ).toMatchObject({ reason: "model_name_taken" })
    const left = await tools.store.read(NAME)
    expect(new TextDecoder().decode(left?.body)).toBe("{}")
  })
})

it("does not call it saved when something else took the name since the first look", async () => {
  await tools.store.write(NAME, "{}")
  const why = { reason: "A test.", expected: "Nothing." }
  expect(
    await variableModelChanges.variable_model_save.run(
      { ...why, model: EXAMPLE } as never,
      asker
    )
  ).toMatchObject({ ok: false, refusal: { reason: "model_name_taken" } })
})

it("says apart that a model is not there, damaged or no longer readable", async () => {
  expect(await refused("variable_model_read", { hash: HASH })).toMatchObject({
    reason: "no_model",
  })
  await tools.store.write(NAME, canonicalModelText(EXAMPLE).slice(1))
  expect(await refused("variable_model_read", { hash: HASH })).toMatchObject({
    reason: "damaged_model",
  })
  // sha256 of this text.
  const later = '{"schemaVersion":2}'
  const hash =
    "bafebd36189ad3688b7b3915ea55d461e0bfcfbdde11e54b0a123999fb6be50f"
  await tools.store.write(`variables/models/${hash}.json`, later)
  expect(await refused("variable_model_read", { hash })).toMatchObject({
    reason: "unreadable_model",
  })
})
