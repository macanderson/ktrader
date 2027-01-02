/**
 * The models over variables (`@ktrader/core/models/model`) in the document store. A model is
 * written once, under the hash of its content, so whoever names a hash (a rule) gets that
 * model or none: the bot, the web app and a study all read it from here.
 *
 *   variables/models/<hash>.json          the canonical text of the model. Never changed or removed
 *   variables/model-stamps/<hash>.json    `{"savedTs": ...}`: when it was first saved
 *
 * No list is kept: two writers could overwrite each other's line. The names are the list.
 * `variables/` is no area of a tenant (`tenant-documents.ts`), so the models are the super user's alone.
 */
import { createHash } from "node:crypto"

import {
  canonicalModelText,
  modelHash,
  parseModel,
  type VariableModel,
} from "@ktrader/core/models/model"

import type { DocumentStore } from "./blob"

export const MODEL_FILES = "variables/models/"
const STAMPS = "variables/model-stamps/"
export const MODEL_HASH = /^[0-9a-f]{64}$/

const nameOf = (hash: string): string => `${MODEL_FILES}${hash}.json`
const stampOf = (hash: string): string => `${STAMPS}${hash}.json`

/**
 * Why there is no model to score with. Whoever reads has to tell them apart:
 * `missing`: nothing was saved under this hash. `damaged`: what lies there is not what was
 * saved. `unreadable`: it is what was saved, and this code does not take it (another version).
 */
export type ModelFileProblem = "missing" | "damaged" | "unreadable"

export type ReadModel =
  | { ok: true; model: VariableModel }
  | { ok: false; problem: ModelFileProblem; message: string }

const refused = (problem: ModelFileProblem, message: string): ReadModel => ({
  ok: false,
  problem,
  message,
})

export async function readModelFile(
  store: DocumentStore,
  hash: string
): Promise<ReadModel> {
  // Also keeps a name such as "../x" out of the store.
  const found = MODEL_HASH.test(hash) ? await store.read(nameOf(hash)) : null
  if (!found)
    return refused("missing", `There is no model saved with the hash ${hash}.`)
  const damaged = refused(
    "damaged",
    `The document ${nameOf(hash)} is damaged: what it holds does not have this hash. Bring it back from an older version in the store (docs/restore.md).`
  )
  // The bytes first: what is intact and no longer parses is not damaged.
  if (createHash("sha256").update(found.body).digest("hex") !== hash)
    return damaged
  let document: unknown
  try {
    document = JSON.parse(new TextDecoder().decode(found.body))
  } catch {
    return damaged
  }
  const parsed = parseModel(document)
  if (!parsed.ok)
    return refused(
      "unreadable",
      `The model ${hash} is whole, but this code can no longer read it: ${parsed.problems
        .map(({ field, message }) => `${field}: ${message}`)
        .join(" ")}`
    )
  // A text that is not the canonical one, saved under the hash of its own bytes.
  return modelHash(parsed.model) === hash
    ? { ok: true, model: parsed.model }
    : damaged
}

export type SavedModel =
  /** `added` is false when this very model was there already. */
  | { saved: true; hash: string; added: boolean }
  /** Something else is under the model's name. Nothing was written. */
  | { saved: false; hash: string }

/**
 * Writes the model once. The model has to come from `parseModel`: another is not checked here
 * and could never be read again.
 */
export async function saveModelFile(
  store: DocumentStore,
  model: VariableModel,
  now: number
): Promise<SavedModel> {
  const text = canonicalModelText(model)
  const hash = modelHash(model)
  const added = (await store.compareAndSwap(nameOf(hash), text, null)) !== null
  if (!added) {
    // "Somebody was first" can be this very write, so look at what is there.
    const found = await store.read(nameOf(hash))
    if (!found || new TextDecoder().decode(found.body) !== text)
      return { saved: false, hash }
  }
  // Only while there is none, so the first time stays. Also for a save that stopped in between.
  await store.compareAndSwap(
    stampOf(hash),
    JSON.stringify({ savedTs: now }),
    null
  )
  return { saved: true, hash, added }
}

/** Null when nobody wrote it down: the save stopped before it, or the document is damaged. */
async function savedTsOf(
  store: DocumentStore,
  hash: string
): Promise<number | null> {
  const found = await store.read(stampOf(hash))
  if (!found) return null
  try {
    const { savedTs } = JSON.parse(new TextDecoder().decode(found.body)) as {
      savedTs?: unknown
    }
    return typeof savedTs === "number" ? savedTs : null
  } catch {
    return null
  }
}

export type ListedModel = { hash: string; savedTs: number | null } & (
  | { asset: string; base: VariableModel["base"]; inputs: number }
  | { problem: ModelFileProblem; message: string }
)

export interface ModelList {
  /** In the order of their hashes. */
  models: ListedModel[]
  /** All that are saved. */
  total: number
  /** What to ask for next with `after`. Null when there is no more. */
  next: string | null
}

async function modelHashes(store: DocumentStore): Promise<string[]> {
  const hashes: string[] = []
  let next: string | null = null
  do {
    const page = await store.list(MODEL_FILES, next)
    for (const { name } of page.documents) {
      const hash = name.slice(MODEL_FILES.length, -".json".length)
      if (MODEL_HASH.test(hash) && name === nameOf(hash)) hashes.push(hash)
    }
    next = page.next
  } while (next !== null)
  return hashes.sort()
}

/** One that cannot be read is listed with its problem, never left out. */
export async function listModelFiles(
  store: DocumentStore,
  { after, most }: { after?: string | undefined; most: number }
): Promise<ModelList> {
  const all = await modelHashes(store)
  const rest = after === undefined ? all : all.filter((hash) => hash > after)
  const hashes = rest.slice(0, most)
  const models = await Promise.all(
    hashes.map(async (hash): Promise<ListedModel> => {
      const [read, savedTs] = await Promise.all([
        readModelFile(store, hash),
        savedTsOf(store, hash),
      ])
      if (!read.ok)
        return { hash, savedTs, problem: read.problem, message: read.message }
      const { asset, base, form } = read.model
      return { hash, savedTs, asset, base, inputs: form.inputs.length }
    })
  )
  return {
    models,
    total: all.length,
    next: rest.length > most ? (hashes.at(-1) ?? null) : null,
  }
}
