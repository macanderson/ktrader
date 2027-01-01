/**
 * No command about an experiment can be left out of `RESEARCH_LOG`, and what it keeps reaches
 * no agent through the log of changes. To add a command: give it a line there.
 */
import { ask, settle, take } from "@ktrader/capabilities/approval"
import { CAPABILITIES, isChange, NAMES } from "@ktrader/capabilities/registry"
import { expect, it } from "vitest"

import { labBench, UNSEEN } from "../testing/lab"
import { NOW, OWNER } from "../testing/tools"

import { logRuleOf, RESEARCH_LOG, type ResearchChange } from "./research-log"
import { callsForAgent } from "./sealed-changes"
import { changeApprovals } from "./store"

const bench = labBench()
const fieldsOf = (name: ResearchChange): string[] =>
  Object.keys(CAPABILITIES[name].input.shape).sort()
const COMMANDS = Object.keys(RESEARCH_LOG) as ResearchChange[]

/** The fields of `why.ts`: an id that says which experiment led to a change of a bot. */
const isWhy = (shape: object): boolean => "reason" in shape

it("has every change that can name an experiment or belongs to the Lab's store", () => {
  for (const name of NAMES.filter(isChange)) {
    const { shape } = CAPABILITIES[name].input
    const isAboutResearch =
      /^(experiment|strategy)_/.test(name) ||
      (!isWhy(shape) &&
        Object.keys(shape).some((field) => /experiment/i.test(field)))
    if (isAboutResearch)
      expect(
        logRuleOf(name),
        `${name} has no line in RESEARCH_LOG of apps/web/server/capabilities/research-log.ts. Say there which of its fields an agent may read in the log of changes.`
      ).not.toBeNull()
  }
})

it.each(COMMANDS)("has every field of %s", (name) => {
  expect(Object.keys(RESEARCH_LOG[name].fields).sort()).toEqual(fieldsOf(name))
})

it.each(
  COMMANDS.filter((name) => typeof RESEARCH_LOG[name].about === "function")
)("keeps what it says is kept of %s", async (name) => {
  await bench.done("experiment_register", UNSEEN)
  const rule = logRuleOf(name)
  /** Every field holds the id, so the rule finds its experiment whichever field it reads. */
  const input = Object.fromEntries(
    fieldsOf(name).map((field) => [
      field,
      /^id$|experimentId$/i.test(field) ? UNSEEN.id : `Secret ${field}.`,
    ])
  )
  const secrets = Object.entries(rule?.fields ?? {})
    .filter(([, said]) => said === "kept")
    .map(([field]) => field)
  await changeApprovals(bench.tools.store, OWNER, (saved) => {
    const asked = ask(saved, {
      ...{ id: "one", capability: name, input, summary: "A change." },
      details: Object.entries(input).map(([label, value]) => ({
        label,
        value,
      })),
      via: "mcp",
      ...{ conversation: null, askedTs: NOW },
    })
    const taken = take(asked, "one", { claim: "one", now: NOW }) ?? []
    return settle(taken, "one", {
      ...{ claim: "one", ok: false, outcome: "Secret outcome." },
    })
  })
  const context = { viewer: OWNER, tools: bench.tools }
  const texts = [
    JSON.stringify(await bench.told("approvals_list", {})),
    JSON.stringify(await bench.told("changes_list", {})),
    JSON.stringify(
      await callsForAgent([{ capability: name, input, ok: true }], context)
    ),
  ]
  for (const text of texts) {
    for (const field of secrets) {
      const value = JSON.stringify(input[field])
      expect(text).not.toContain(`"${field}":${value}`)
      expect(text).not.toContain(`"label":"${field}","value":${value}`)
      expect(text).not.toContain(`Secret ${field}.`)
    }
    if (rule?.outcome !== "shown") expect(text).not.toContain("Secret outcome.")
  }
})
