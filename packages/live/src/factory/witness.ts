/**
 * The witness: a judge at a fixed commit, on a machine of its own, does the same work again and says its own
 * words. Where the two differ `bookOf` says "disputed", and that blocks nothing.
 *
 * It sees the ledger as it stood when the work began, so both count the same tries.
 */
import type { WitnessLine } from "@ktrader/core/factory/book"
import { PROGRAM_JUDGE_FORM } from "@ktrader/core/factory/settings"

import { forwardTo, readStarted } from "./judge"
import type { JudgeSetup } from "./judge-days"

/** `of` is the moment of the reading or forward line that is done again. */
export async function witness(
  setup: JudgeSetup,
  of: number
): Promise<WitnessLine> {
  if (!setup.wrap?.length)
    throw new Error("The programs are not shut off, so nothing is read.")
  const { lines } = setup
  const line = lines.find(
    (one) => one.at === of && (one.kind === "reading" || one.kind === "forward")
  )
  // Its numbers go nowhere, so there is nothing to lock.
  const open: JudgeSetup = { ...setup, numbersKey: null }
  const said: WitnessLine = {
    at: setup.now,
    form: PROGRAM_JUDGE_FORM,
    judge: setup.judge,
    kind: "witness",
    of,
    words: [],
    ...{ earned: [], stopped: [], agreed: [], doubted: [], missing: [] },
  }
  if (line?.kind === "forward") {
    const before = { ...open, lines: lines.slice(0, lines.indexOf(line)) }
    const again = await forwardTo(before, line.day)
    if (!again) return said
    const { earned, stopped, agreed, doubted } = again
    const missing = again.missing.map(({ id }) => id)
    return { ...said, earned, stopped, agreed, doubted, missing }
  }
  const started = lines.find(
    (one) =>
      one.kind === "started" && line?.kind === "reading" && one.at === line.of
  )
  if (started?.kind !== "started")
    throw new Error("No reading and no forward day has this moment.")
  const again = await readStarted(open, started)
  return {
    ...said,
    // One that it would have refused has no word here, and is then disputed.
    words: again.flatMap((one) =>
      one.kind === "reading"
        ? one.results.map(({ id, word }) => ({ id, word }))
        : []
    ),
  }
}
