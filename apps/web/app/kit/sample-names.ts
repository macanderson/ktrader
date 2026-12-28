/** The pages that can be looked at with sample data, at /kit/<name>. */
export const SAMPLE_NAMES = [
  "now",
  "now-closing",
  "now-closed",
  "now-practice",
  "levels",
  "flow",
  "markets",
  "backtest",
  "backtest-no-trades",
  "bot",
  "bot-stopped",
  "bot-playbook",
  "news",
  "journal",
  "lab",
  "loading",
] as const

export type SampleName = (typeof SAMPLE_NAMES)[number]
