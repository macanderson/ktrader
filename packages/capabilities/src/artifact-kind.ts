/** The kinds of a report. Apart from `artifact.ts`, so that a page can name them without loading zod. */
export const ARTIFACT_KINDS = [
  "performance",
  "strategy",
  "market",
  "research",
  "statement",
  "other",
] as const
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number]

export const ARTIFACT_KIND_WORDS: Readonly<Record<ArtifactKind, string>> = {
  performance: "Performance",
  strategy: "Strategy",
  market: "Market",
  research: "Research",
  statement: "Statement",
  other: "Report",
}
