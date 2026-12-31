/**
 * `arxiv_search`: research papers from arXiv (`@ktrader/feeds/arxiv/search`).
 *
 * arXiv allows one request every three seconds over one connection, for all our servers
 * together, and asks everybody to keep what came back, since it adds papers once a day. So
 * one stored document says whose turn it is and holds the answers of today.
 */
import type { DocumentStore } from "@ktrader/db"
import {
  type Check,
  isId,
  isMoment,
  isText,
  listOf,
  orNull,
  shape,
} from "@ktrader/db/check"
import {
  jsonDocument,
  type JsonDocument,
  updateDocument,
} from "@ktrader/db/documents"
import {
  arxivAddress,
  type ArxivPaper,
  readArxiv,
} from "@ktrader/feeds/arxiv/search"
import { explain, SourceError } from "@ktrader/feeds/http"

import { no, type Reader, yes } from "./handler"
import { at } from "./plain"
import type { Tools } from "./tools"

const SECOND_MS = 1_000
const DAY_MS = 86_400_000

/** What arXiv's terms ask for between two requests. */
const PAUSE_MS = 3 * SECOND_MS
/** After a request that failed, so that nobody hammers at arXiv while it is down. */
const PAUSE_AFTER_FAILURE_MS = 60 * SECOND_MS
/** A request takes 8 seconds at most (`http.ts`). A server that died in one frees the turn by then. */
const TURN_ENDS_MS = 15 * SECOND_MS
/** How long a search waits for the turns of others. */
const PATIENCE_MS = 30 * SECOND_MS

/** Enough for a day of an agent. A search whose answer fell out is sent again. */
const MOST_ANSWERS = 20
/** Some papers have thousands. */
const MOST_AUTHORS = 6

interface KeptAnswer {
  address: string
  ts: number
  /** As it was given. */
  value: unknown
}
interface ArxivTurns {
  /** Whose request is on its way. Null when there is none. */
  holder: string | null
  /** From when on the next one may be sent. */
  freeTs: number
  /** The newest first. Those of an earlier day no longer count. */
  answers: KeptAnswer[]
}
const NOBODY: ArxivTurns = { holder: null, freeTs: 0, answers: [] }

const isAnything: Check<unknown> = (_value): _value is unknown => true
const isTurns = shape<ArxivTurns>({
  holder: orNull(isId),
  freeTs: isMoment,
  answers: listOf(shape({ address: isText, ts: isMoment, value: isAnything })),
})
const TURNS: JsonDocument<ArxivTurns> = jsonDocument(
  "arxiv/turns.json",
  (saved) => (isTurns(saved) ? saved : null)
)

const today = ({ answers }: ArxivTurns, now: number): KeptAnswer[] =>
  answers.filter(
    ({ ts }) => Math.floor(ts / DAY_MS) === Math.floor(now / DAY_MS)
  )

type Turn =
  | { kind: "ours" }
  /** Somebody asked the same today. */
  | { kind: "known"; value: unknown }
  | { kind: "later"; freeTs: number }

/** Waits until `me` may send a request, but not for ever. */
async function takeTurn(
  { store, now, wait }: Tools,
  me: string,
  address: string
): Promise<Turn> {
  const giveUpTs = now() + PATIENCE_MS
  for (;;) {
    let turn = { kind: "ours" } as Turn
    await updateDocument(store, TURNS, (saved) => {
      const turns = saved ?? NOBODY
      const ts = now()
      const known = today(turns, ts).find((one) => one.address === address)
      turn = known
        ? { kind: "known", value: known.value }
        : turns.freeTs > ts && turns.holder !== me
          ? { kind: "later", freeTs: turns.freeTs }
          : { kind: "ours" }
      return turn.kind === "ours"
        ? { ...turns, holder: me, freeTs: ts + TURN_ENDS_MS }
        : null
    })
    if (turn.kind !== "later" || turn.freeTs > giveUpTs) return turn
    await wait(Math.max(0, turn.freeTs - now()))
  }
}

/** Lets the next one in after a pause. A turn that somebody else has taken since stays theirs. */
const endTurn = (
  store: DocumentStore,
  me: string,
  ts: number,
  pauseMs: number,
  answer?: KeptAnswer
): Promise<void> =>
  updateDocument(store, TURNS, (saved) => {
    const turns = saved ?? NOBODY
    const others = today(turns, ts).filter(
      (one) => one.address !== answer?.address
    )
    return {
      ...turns,
      ...(turns.holder === me ? { holder: null, freeTs: ts + pauseMs } : {}),
      answers: answer ? [answer, ...others].slice(0, MOST_ANSWERS) : others,
    }
  })

const plainPaper = (paper: ArxivPaper) => ({
  id: paper.id,
  title: paper.title,
  authors: [
    ...paper.authors.slice(0, MOST_AUTHORS),
    ...(paper.authors.length > MOST_AUTHORS
      ? [`and ${paper.authors.length - MOST_AUTHORS} more`]
      : []),
  ],
  firstVersion: at(paper.publishedTs)?.slice(0, 10),
  thisVersion: at(paper.changedTs)?.slice(0, 10),
  subjects: paper.subjects,
  summary: paper.summary,
  url: `https://arxiv.org/abs/${paper.id}`,
})

export const searchArxiv: Reader<"arxiv_search"> = async (asked, { tools }) => {
  const { store, now, newId } = tools
  const address = arxivAddress(asked)
  const me = newId()
  const turn = await takeTurn(tools, me, address)
  if (turn.kind === "known") return yes(turn.value)
  if (turn.kind === "later")
    return no(
      503,
      "busy",
      `arXiv can be asked again from ${at(turn.freeTs)} on. It allows one search every three seconds, and one that failed is followed by a longer pause.`
    )

  let answer
  try {
    answer = readArxiv(await tools.arxiv(address))
  } catch (error) {
    const askedMs = error instanceof SourceError ? error.retryAfterMs : 0
    const pauseMs = Math.max(PAUSE_AFTER_FAILURE_MS, Math.min(askedMs, DAY_MS))
    await endTurn(store, me, now(), pauseMs)
    return no(
      502,
      "arxiv",
      `arXiv gave no answer. ${explain(error)} Try again from ${at(now() + pauseMs)} on.`
    )
  }
  if (!answer.ok) {
    await endTurn(store, me, now(), PAUSE_MS)
    return no(
      400,
      "search",
      `arXiv could not read this search. It says: ${answer.error}. Check the quotes and brackets.`
    )
  }
  const after = asked.skip + answer.papers.length
  const value = {
    found: answer.total,
    papers: answer.papers.map(plainPaper),
    next: answer.papers.length > 0 && after < answer.total ? after : null,
  }
  await endTurn(store, me, now(), PAUSE_MS, { address, ts: now(), value })
  return yes(value)
}
