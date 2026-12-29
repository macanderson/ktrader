/**
 * What the Bot page says about the versions of the bot on its server: which one
 * trades, which one is ready, and how a move to another one goes.
 */
import {
  type BotRelease,
  type BotVersion,
  isMoving,
  MOVE_ASK_MS,
  newStrategies,
  RELEASE_SILENT_MS,
} from "@ktrader/core/release"
import { findVersion, versionName } from "@ktrader/core/strategy/catalog"
import { dayOfYear, timeOfDay } from "@ktrader/ui/lib/format"

const MINUTE = 60_000
/** How long the page says that a move went well. */
const DONE_MS = 60 * MINUTE

/** "Dec 28, 2:30 PM". */
const moment = (ts: number): string => `${dayOfYear(ts)}, ${timeOfDay(ts)}`

/** The commit the way people name it: its first seven characters. */
export const shortCommit = (commit: string): string => commit.slice(0, 7)

/** "a919017 from Dec 28, 2:30 PM". */
export const versionWords = ({ commit, ts }: BotVersion): string =>
  `${shortCommit(commit)} from ${moment(ts)}`

export interface ReleaseNews {
  title: string
  lines: string[]
  /** Something went wrong. */
  isProblem: boolean
  /** The button that opens the window about the new version. Null: there is none. */
  button: "See what is new" | "Try again" | null
}

const changesWords = (count: number): string =>
  count === 1
    ? "It has 1 change since the version that trades."
    : `It has ${count.toLocaleString("en-US")} changes since the version that trades.`

const WAITS = "Both bots trade on with the old one until you move them."

/** What to say above the bot's status. Null while there is nothing new. */
export function releaseNews(
  release: BotRelease | null,
  now: number
): ReleaseNews | null {
  if (release === null) return null
  const { move, ready, current } = release
  // Trying again is for a move to this version, and not for one back.
  const button =
    ready === null
      ? null
      : move?.commit === ready.commit
        ? "Try again"
        : "See what is new"
  if (isMoving(move, now)) {
    const isBack = move.commit === release.previous?.commit
    return {
      title: isBack
        ? "Going back to the version before"
        : "Moving to the new version",
      lines: [
        move.state === "asked"
          ? "The server picks this up within a minute."
          : "The server starts it next to the version that trades. That takes about three minutes.",
        "Both bots trade on until it is ready.",
      ],
      isProblem: false,
      button: null,
    }
  }
  const isFresh = move !== null && now - move.ts <= DONE_MS
  // What is left to do after a move comes before news of yet another version.
  if (move?.state === "done" && isFresh && (move.problem !== null || !ready))
    return {
      title: `Moved to version ${shortCommit(current.commit)}`,
      lines: [
        `Both bots run on it since ${timeOfDay(move.ts)}.`,
        ...(move.problem === null ? [] : [move.problem]),
      ],
      isProblem: move.problem !== null,
      button: ready && "See what is new",
    }
  if (move?.state === "failed" && isFresh)
    return {
      title: "The bot was not moved",
      lines: [move.problem ?? "The version before goes on."],
      isProblem: true,
      button,
    }
  // Nobody at the server saw the click, or saw it and never said what came of it.
  if (move?.state === "asked" || move?.state === "moving") {
    if (now - move.askedTs <= DONE_MS)
      return {
        title: "The server has not answered",
        lines: [
          move.state === "asked"
            ? `You asked for a move ${Math.round(MOVE_ASK_MS / MINUTE)} minutes ago or more, and the server has not picked it up. The version that ran goes on.`
            : "The move takes longer than it should. Look at the status below: it says whether the bot trades.",
        ],
        isProblem: true,
        button,
      }
  }
  if (ready)
    return {
      title: "A new version is ready",
      lines: [changesWords(ready.count), WAITS],
      isProblem: false,
      button: "See what is new",
    }
  return null
}

/** A strategy version that comes with the new version of the bot. */
export interface NewStrategy {
  id: string
  name: string
  /** Empty when this page does not know it yet. */
  note: string
}

export function strategiesToPick(release: BotRelease): NewStrategy[] {
  const { ready } = release
  if (!ready) return []
  return newStrategies(release, ready.commit).map((id) => {
    const version = findVersion(id)
    return {
      id,
      name: version ? versionName(version) : id,
      note: version?.note ?? "",
    }
  })
}

/** What a move does, a paragraph each. */
export const MOVE_WORDS: readonly string[] = [
  "The new version starts next to the old one, and both bots trade on until it is ready. Then the trading moves over within seconds. What they hold, your settings and a 90-day run stay as they are.",
  "If the new version would trade a strategy differently from before, that bot buys nothing more until you stop it and start it again. The page says so then.",
]

/** The same for the way back. */
export const BACK_WORDS: readonly string[] = [
  "The version before starts next to the one that trades, and both bots trade on until it is ready. Then the trading moves over within seconds. What they hold, your settings and a 90-day run stay as they are.",
  "You can move to the new version again at any time.",
]

/** What a strategy that was picked for the move changes. */
export function pickWords(
  paper: string | null,
  real: string | null
): string | null {
  const lines = [
    paper === null
      ? null
      : "A new strategy on paper ends a 90-day run that is under way, for good, and opens a new paper account.",
    real === null
      ? null
      : "The bot with real money trades the new strategy as soon as the move is done, or from its next start when it is off.",
  ].filter((line) => line !== null)
  return lines.length === 0 ? null : lines.join(" ")
}

/** Why no new version may show up, for the panel under Setup. Null when all is well. */
export function lookProblem(release: BotRelease, now: number): string | null {
  if (now - release.checkedTs > RELEASE_SILENT_MS)
    return `The server has not looked for new versions since ${moment(release.checkedTs)}. docs/bot-on-aws.md says how to find out why.`
  return release.problem
}
