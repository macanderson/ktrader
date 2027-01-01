/** `record_read`: the record of the account, of the list of bots or of one bot, and whether it is whole. */
import { commandRecord } from "../../app/api/bot/audit"
import { listRecord } from "../../app/api/bots/list-log"
import { accountRecord } from "../record/account"
import { checkRecord, type Line, newestLines } from "../record/record"

import { type Reader, no, yes } from "./handler"
import { givenBy } from "./given-commands"
import { at } from "./plain"

const isChange = ({ kind }: Line): boolean => kind !== "outcome"

export const readRecord: Reader<"record_read"> = async (
  { of, most },
  { tools, viewer }
) => {
  const listed =
    of === "account" || of === "bots" ? null : await tools.listedBot(of)
  if (listed?.ok === false) return listed
  const folder = listed
    ? commandRecord(listed.value.viewer)
    : of === "bots"
      ? listRecord(viewer)
      : accountRecord(viewer)
  const [found, check] = await Promise.all([
    newestLines(
      tools.store,
      folder,
      (lines) => lines.filter(isChange).length >= most
    ),
    checkRecord(tools.store, folder),
  ])
  if (found.state === "damaged")
    return no(409, "damaged", `${found.name} cannot be read.`)
  const outcomes = new Map<string, unknown>()
  for (const { kind, id, outcome } of found.lines)
    if (kind === "outcome") outcomes.set(id, outcome)
  return yes({
    of,
    ...check,
    changes: found.lines
      .filter(isChange)
      .slice(0, most)
      .map(({ seq, prev: _, id, ts, userId: __, by, ...line }) => ({
        line: seq,
        id,
        time: at(ts),
        by: givenBy(typeof by === "string" ? by : undefined),
        ...line,
        outcome:
          outcomes.get(id) ??
          "The answer got lost. It may or may not have happened.",
      })),
  })
}
