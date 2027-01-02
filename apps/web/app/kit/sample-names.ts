/** The pages that can be looked at with sample data, at /kit/<name>. */
export const SAMPLE_NAMES = [
  "up-down",
  "up-down-closing",
  "up-down-closed",
  "up-down-practice",
  "hour",
  "flow",
  "flow-unknown",
  "markets",
  "backtest",
  "backtest-no-trades",
  "bot",
  "bot-stopped",
  "news",
  "news-quiet",
  "journal",
  "lab",
  "shepherd",
  "shepherd-off",
  "charts",
  "loading",
] as const

export type SampleName = (typeof SAMPLE_NAMES)[number]
