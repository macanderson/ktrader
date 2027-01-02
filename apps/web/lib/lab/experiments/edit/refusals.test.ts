/** A form of the Lab may not show a person the words for an agent, which name commands. */
import { readFile } from "node:fs/promises"
import path from "node:path"

import { expect, it } from "vitest"

import { refusalWords } from "./refusals"

const CAPABILITIES = path.resolve(
  import.meta.dirname,
  ...["..", "..", "..", "..", "server", "capabilities"]
)

/** What answers the forms: every file with a refusal that one of them can meet. */
const FILES = [
  ...["experiments", "experiments-read", "experiment-plan"],
  ...["experiment-readings", "experiment-runs", "study-runs"],
  ...["coding-server", "coding"],
]

/** Reasons of these files that no form can meet, or whose own words are good for a person. */
const LEFT_OUT: Readonly<Record<string, string>> = {
  coding: "The words of Stella's server.",
  no_coding: "It names the settings that are missing, and no command.",
  drops_done: "The forms add steps and never send the list.",
  follows_nothing: "The form of the plan has no field for followsId.",
  passed_wrong: "The form sends no answer of its own, so it is worked out.",
  days_reversed: "The form of a reading has no days.",
  bad_luck_share: "The form of a reading has no share of luck.",
}

const reasons = async (): Promise<string[]> => {
  const texts = await Promise.all(
    FILES.map((file) => readFile(path.join(CAPABILITIES, `${file}.ts`), "utf8"))
  )
  return texts.flatMap((text) =>
    // Most are `no(409, "reason", …)`. Some have the status worked out, over several lines.
    [...text.matchAll(/\bno\(\s*[^"`]*?"([a-z_]+)",/g)].flatMap(
      ([, reason]) => reason ?? []
    )
  )
}

it("has words for a person for every refusal that a form can meet", async () => {
  // Its calls are inside of a helper, and a version is looked up elsewhere.
  const all = new Set([...(await reasons()), "study_not_started", "no_version"])
  expect(all.size).toBeGreaterThan(25)
  for (const reason of all) {
    const words = refusalWords(reason)
    if (Object.hasOwn(LEFT_OUT, reason)) expect(words, reason).toBeNull()
    else expect(words, `${reason} needs a line in refusals.ts`).not.toBeNull()
    expect(words ?? "", reason).not.toMatch(/experiment_|_list|[{}]|"corrects/)
  }
  for (const reason of Object.keys(LEFT_OUT))
    expect(all, `${reason} is gone: take it out of LEFT_OUT`).toContain(reason)
})

it("has none for a reason that it does not know", () => {
  expect(refusalWords("something_new")).toBeNull()
  expect(refusalWords("toString")).toBeNull()
})
