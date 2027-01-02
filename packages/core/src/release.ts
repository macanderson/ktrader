/**
 * The versions of the bot on its server: which one trades, which one waits for the
 * owner, and what came of the last move.
 *
 * The server fetches every version that has passed all checks and puts it next to the
 * one that trades. Nothing moves until the owner says so on the Bot page. Both write
 * into one document, so each change here takes the saved one and returns the next.
 */
import type { BotSide } from "./bot"
import type { BotMoney } from "./money"

export interface BotVersion {
  /** The whole commit on main. */
  commit: string
  /** When it was made. */
  ts: number
  /** The version of ktrader's private package in its image. Left out for a public image, which has none: docs/bot-private-package.md. */
  package?: string
}

/** Enough of a version to tell it from another: one commit can be there with a package and without, or with two of them. */
type Named = Pick<BotVersion, "commit" | "package">
/** The versions that are on the server. */
type Versions = { current: Named; ready: Named | null; previous: Named | null }
/** A version as a move names it. `package`: null for none, left out where only public images are, and by a page from before packages. */
export type AskedVersion = Pick<BotMove, "commit" | "package">

const isSameVersion = (one: Named, other: Named): boolean =>
  one.commit === other.commit && one.package === other.package

/** How a move or a press names `version`. While the server has no private image it is the commit alone, as it always was. */
export function askedPackage(
  { current, ready, previous }: Versions,
  version: Named
): { package?: string | null } {
  return [current, ready, previous].some((one) => one?.package !== undefined)
    ? { package: version.package ?? null }
    : {}
}

/** Whether a move asks for `version`. One that names no package asks for any of that commit. */
export const isMoveTo = (move: AskedVersion, version: Named): boolean =>
  move.commit === version.commit &&
  (move.package === undefined || move.package === (version.package ?? null))

/** Which of the ready version and the one before a move asks for. Null: neither, or a page from before packages cannot tell which of two. */
function targetOf(
  { ready, previous }: Versions,
  ask: AskedVersion
): Named | null {
  const [first, second] = [ready, previous].filter(
    (one) => one !== null && isMoveTo(ask, one)
  )
  return (second === undefined && first) || null
}

export interface ReadyVersion extends BotVersion {
  /** When the server had it. */
  readyTs: number
  /** What changed since the version that trades, newest first. Not all of it when there is a lot. */
  changes: string[]
  /** How many changes there are in all. */
  count: number
}

/** The strategy version that each bot trades from the move on, by its id in the catalog. Null keeps what it has. */
export type StrategyPicks = Record<BotSide, string | null>

/**
 * The plan that each bot with a new strategy had when the owner asked, by `planKey`. One
 * that has another plan at the end of the move keeps it. A side that is left out was not
 * looked at, and its new strategy replaces any plan.
 */
export type PicksOn = Partial<Record<BotSide, string>>

/**
 * What this version reads in the trading settings and one from before it takes for
 * damaged: that bot would read no command any more and stay off. A setting that comes
 * later belongs here too, and in `settingsInUse`.
 */
export const LATE_SETTINGS = ["moveCash"] as const
export type LateSetting = (typeof LATE_SETTINGS)[number]

/** Which of them the saved settings of a bot hold. */
export const settingsInUse = (
  money: Pick<BotMoney, LateSetting> | null | undefined
): LateSetting[] => LATE_SETTINGS.filter((name) => money?.[name] !== undefined)

/** One move to another version, from the owner's click to its end. */
export interface BotMove {
  id: string
  commit: string
  /** See `AskedVersion`. */
  package?: string | null
  strategies: StrategyPicks
  /** Left out by a page from before it, and by an agent that wants to replace any plan. */
  onPlan?: PicksOn
  askedTs: number
  /** `asked` until the server has seen it. The old version trades until `done`, and goes on after `failed`. */
  state: "asked" | "moving" | "done" | "failed"
  /** Since when it is in this state. */
  ts: number
  /** What went wrong, for the owner. A move that is done can have one too: a strategy that was not put on duty. */
  problem: string | null
}

export interface BotRelease {
  /** When the server last said that it looks for new versions. */
  checkedTs: number
  current: BotVersion
  /** The newest version. Null while the one that trades is the newest. */
  ready: ReadyVersion | null
  /** The one before, which is still on the server. */
  previous: BotVersion | null
  /** The strategy versions that each of these versions knows, by commit. One that is missing here has not said. */
  strategies: Record<string, string[]>
  /** Which of `LATE_SETTINGS` each of these versions reads, by commit. One that is missing here has not said, and reads none that is sure. */
  settings?: Record<string, string[]>
  move: BotMove | null
  /** Why the server cannot fetch new versions. */
  problem: string | null
}

/** What the server finds at one look. */
export interface ReleaseFacts {
  current: BotVersion
  ready: Omit<ReadyVersion, "readyTs"> | null
  previous: BotVersion | null
  /** The version that looks, the strategy versions it knows and the settings it reads. */
  own: { commit: string; strategies: string[]; settings: string[] }
  problem: string | null
}

/** What the server has to do after a look. `finish`: the version trades already, and the rest of the move is still to do. */
export interface ReleaseStep {
  kind: "move" | "finish"
  move: BotMove
}

const MINUTE = 60_000
/** The server looks once a minute. A click that it has not seen after this long does nothing any more. */
export const MOVE_ASK_MS = 10 * MINUTE
/** A move takes some minutes. After this long nobody is at it any more. */
export const MOVE_MS = 20 * MINUTE
/** The server says at least this often that it still looks. */
export const RELEASE_NEWS_MS = 10 * MINUTE
/** After this long without a word the server does not look for new versions. */
export const RELEASE_SILENT_MS = 3 * RELEASE_NEWS_MS

/** Whether a move is under way. No other one can begin before it has ended. */
export const isMoving = (
  move: BotMove | null,
  now: number
): move is BotMove & { state: "asked" | "moving" } =>
  (move?.state === "asked" && now - move.askedTs <= MOVE_ASK_MS) ||
  (move?.state === "moving" && now - move.ts <= MOVE_MS)

/** The strategy versions that come with `commit` and that the version in use does not know. Empty when that is not known. */
export function newStrategies(
  { current, strategies }: Pick<BotRelease, "current" | "strategies">,
  commit: string
): string[] {
  const known = strategies[current.commit]
  if (known === undefined) return []
  return (strategies[commit] ?? []).filter((id) => !known.includes(id))
}

const failed = (move: BotMove, now: number, problem: string): BotMove => ({
  ...move,
  state: "failed",
  ts: now,
  problem,
})

/** What is left to do about the last move. Only one process looks at a time, so nobody is at a move when this is asked. */
function stepOf(
  move: BotMove | null,
  facts: ReleaseFacts,
  now: number
): { move: BotMove | null; kind: ReleaseStep["kind"] | null } {
  if (move === null || move.state === "done" || move.state === "failed")
    return { move, kind: null }
  // Also when the version trades by now: somebody has moved the bot by hand since then.
  if (move.state === "asked" && now - move.askedTs > MOVE_ASK_MS)
    return {
      move: failed(
        move,
        now,
        "The server was away and saw your click too late, so it did nothing. Try it again."
      ),
      kind: null,
    }
  const { current, ready, previous } = facts
  const target = targetOf(facts, move)
  const begun: BotMove = { ...move, state: "moving", ts: now, problem: null }
  // A click that names no package is done only when nothing else of its commit is there. One
  // that was under way names a package wherever any version has one: without, it was to the
  // public image, and another one of that commit can have arrived since.
  const isThere =
    move.package === undefined
      ? move.commit === current.commit &&
        (move.state === "moving" ||
          ![ready, previous].some((one) => one?.commit === move.commit))
      : isMoveTo(move, current)
  if (isThere) return { move: begun, kind: "finish" }
  if (move.state === "moving")
    return {
      move: failed(
        move,
        now,
        "The move was cut off, and the version before goes on. Try it again."
      ),
      kind: null,
    }
  return target
    ? // From here on the move names exactly one version.
      {
        move: { ...begun, ...askedPackage(facts, target) },
        kind: "move",
      }
    : {
        move: failed(
          move,
          now,
          "Another version arrived just then, so nothing was moved. Look at what is new and choose again."
        ),
        kind: null,
      }
}

/** The document after one look of the server, and what the server has to do next. */
export function afterLook(
  saved: BotRelease | null,
  facts: ReleaseFacts,
  now: number
): { release: BotRelease; step: ReleaseStep | null } {
  const { current, ready, previous, own, problem } = facts
  const { move, kind } = stepOf(saved?.move ?? null, facts, now)
  const wanted = [current, ready, previous].map((one) => one?.commit)
  /** What the versions on the server have said, with what this one says. */
  const said = (
    before: Record<string, string[]> | undefined,
    mine: string[]
  ): Record<string, string[]> =>
    Object.fromEntries(
      Object.entries({ ...before, [own.commit]: mine }).filter(([commit]) =>
        wanted.includes(commit)
      )
    )
  const release: BotRelease = {
    checkedTs: now,
    current,
    ready: ready && {
      ...ready,
      readyTs:
        saved?.ready && isSameVersion(saved.ready, ready)
          ? saved.ready.readyTs
          : now,
    },
    previous,
    strategies: said(saved?.strategies, own.strategies),
    settings: said(saved?.settings, own.settings),
    move,
    problem,
  }
  return { release, step: kind && move && { kind, move } }
}

/** Whether `next` says something new, or it is time to say again that the server looks. */
export function isReleaseNews(
  saved: BotRelease | null,
  next: BotRelease
): boolean {
  if (saved === null || next.checkedTs - saved.checkedTs >= RELEASE_NEWS_MS)
    return true
  const text = (release: BotRelease): string =>
    JSON.stringify({ ...release, checkedTs: 0 })
  return text(saved) !== text(next)
}

/** The document once the move `id` has ended. Null when it is about another move, or about none that is under way. */
export function afterMove(
  saved: BotRelease | null,
  id: string,
  { ok, problem }: { ok: boolean; problem: string | null },
  now: number
): BotRelease | null {
  if (saved?.move?.id !== id || saved.move.state !== "moving") return null
  const { move, ready, current, previous } = saved
  const state = ok ? "done" : "failed"
  const ended: BotRelease = {
    ...saved,
    move: { ...move, state, ts: now, problem },
  }
  if (!ok || isMoveTo(move, current)) return ended
  const isNewest = ready !== null && isMoveTo(move, ready)
  const next = isNewest ? ready : previous
  return {
    ...ended,
    current: {
      commit: move.commit,
      ts: next?.ts ?? move.ts,
      ...(next?.package !== undefined && { package: next.package }),
    },
    // The next look finds out what else there is.
    ready: isNewest ? null : ready,
    previous: isNewest ? current : null,
  }
}

/**
 * Why the owner cannot move the bot to this version now. Null when it can.
 *
 * @param inUse What `settingsInUse` finds in the settings of the bots.
 */
export function moveProblem(
  release: BotRelease | null,
  ask: Pick<BotMove, "commit" | "package" | "strategies">,
  now: number,
  inUse: readonly LateSetting[]
): string | null {
  if (release === null)
    return "The bot's server does not fetch new versions yet. Update the bot once by hand: docs/bot-on-aws.md says how."
  if (isMoving(release.move, now))
    return "The bot is moving to another version right now. Wait until that has ended."
  const { commit, strategies } = ask
  const picks = [strategies.paper, strategies.real].filter((id) => id !== null)
  const target = targetOf(release, ask)
  if (target !== null && target === release.ready)
    return picks.every((id) => release.strategies[commit]?.includes(id))
      ? null
      : "The new version does not know this strategy. Load the page again and choose another one."
  if (target === null) {
    const isTwice =
      ask.package === undefined &&
      [release.ready, release.previous].filter((one) => one?.commit === commit)
        .length > 1
    return isTwice
      ? 'Two versions of that commit are there, with different private packages. Name the one that you mean with "package": its version, or null for the one without.'
      : "This version is not ready on the server any more. Look at what is new and choose again."
  }
  if (picks.length > 0)
    return "The version before may not know this strategy. Go back first, then assign it on the Strategies page."
  const reads = release.settings?.[commit] ?? []
  return inUse.every((name) => reads.includes(name))
    ? null
    : 'The version before can\'t read that the bot leaves cash where it is, and would not trade. Switch "Use the cash in every part of the account" on in the trading settings, then go back.'
}

/** The document with a new move in it, for the server to find. */
export const withMove = (
  release: BotRelease,
  ask: Pick<BotMove, "id" | "commit" | "package" | "strategies" | "onPlan">,
  now: number
): BotRelease => ({
  ...release,
  move: { ...ask, askedTs: now, state: "asked", ts: now, problem: null },
})
