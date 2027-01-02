/** The words that the template itself says, the same on a screen and on paper. */
import type { Artifact, BlockOrigin } from "@ktrader/capabilities/artifact"
import { fullDate, timeOfDay } from "@ktrader/ui/lib/format"

/** Times are New York time everywhere in ktrader, and a page that is passed on has to say so. */
export const readWords = (ts: number): string =>
  `${fullDate(ts)}, ${timeOfDay(ts)} New York time`

export const originWords = ({ source, readTs, lacks }: BlockOrigin): string =>
  source === null
    ? "Worked out or written by the agent, not read from ktrader's records."
    : `From ${source}.${readTs === null ? "" : ` Read ${readWords(readTs)}.`}${lacks ? ` Not all of it could be read: ${lacks.join(" ")}` : ""}`

export const leftWords = (left: number): string =>
  `${left.toLocaleString("en-US")} more ${left === 1 ? "row is" : "rows are"} not shown.`

export const madeWords = ({ madeTs }: Pick<Artifact, "madeTs">): string =>
  `Made ${readWords(madeTs)}`

/** The line below the title. */
export const aboutWords = ({
  period,
  account,
  madeTs,
}: Pick<Artifact, "period" | "account" | "madeTs">): string =>
  [period, account, madeWords({ madeTs })]
    .filter((one) => one !== null)
    .join("  ·  ")
