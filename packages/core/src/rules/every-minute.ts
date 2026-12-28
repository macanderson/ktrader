/**
 * The rule on duty in the paper bot: the learned odds, bought in every minute that
 * qualifies, as the study behind them did. The preset `learned-odds` buys once a window.
 *
 * It is not one of the `PRESETS`: the playbook chooses from those, and the test of
 * January 2027 is about the preset as it was frozen.
 */
import type { Rule } from "../rule"
import { PRESETS } from "./presets"
import type { Preset } from "./presets"

/** The preset this rule comes from. It was on duty before. */
export const LEARNED_ODDS: Rule = presetRule("learned-odds")

export const EVERY_MINUTE: Preset = {
  id: "learned-odds-every-minute",
  name: "Learned odds every minute",
  note: "Learned odds, bought again in every minute that still looks cheap. The contracts of one window mostly win or lose together.",
  // With 14 to 2 minutes left there are 13 turns.
  rule: { ...LEARNED_ODDS, every: 60, maxEntries: 13 },
}

function presetRule(id: string): Rule {
  const preset = PRESETS.find((one) => one.id === id)
  if (!preset) throw new Error(`The rule ${id} is gone from the presets.`)
  return preset.rule
}
