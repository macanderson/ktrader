/**
 * How the owner looks at the list of sessions: the choices that this browser remembers, what a page
 * asks the server because of them, and how ten more rows join those that are there. Pure.
 */
import {
  GROUPINGS,
  type Grouping,
  isOneOf,
  MOST_ROWS,
  ROWS_A_PAGE,
  SESSION_KINDS,
  type SessionKind,
  type SessionsShown,
} from "./sessions"

export const SESSION_VIEW = "ktrader-sessions-view"

export interface SessionView {
  by: Grouping
  kind: SessionKind | "all"
  /** The groups that were opened or closed by hand. */
  open: Record<string, boolean>
}
export const FIRST_VIEW: SessionView = { by: "time", kind: "all", open: {} }

export function parseView(text: string | null): SessionView {
  try {
    const saved = JSON.parse(text ?? "null") as Partial<SessionView> | null
    return {
      by: isOneOf(GROUPINGS, saved?.by) ? saved.by : FIRST_VIEW.by,
      kind: isOneOf(SESSION_KINDS, saved?.kind) ? saved.kind : "all",
      open: Object.fromEntries(
        Object.entries(saved?.open ?? {}).filter(
          ([, isOpen]) => typeof isOpen === "boolean"
        )
      ),
    }
  } catch {
    return FIRST_VIEW
  }
}

/**
 * How many rows each group shows from now on. Once the owner has touched a group, each keeps what
 * it has, so that no other group opens or closes by itself.
 */
export function rowsShown(
  { groups }: Pick<SessionsShown, "groups">,
  { open }: SessionView
): Record<string, number> {
  const rows: Record<string, number> = {}
  for (const [id, isOpen] of Object.entries(open))
    rows[id] = isOpen ? ROWS_A_PAGE : 0
  for (const { id, rows: held } of groups)
    if (rows[id] !== 0)
      rows[id] =
        held.length === 0
          ? (rows[id] ?? 0)
          : Math.ceil(held.length / ROWS_A_PAGE) * ROWS_A_PAGE
  return rows
}

/** What the address of the list gets. */
export function sessionsQuery(
  { by, kind, open }: SessionView,
  isArchivedShown: boolean,
  rows: Readonly<Record<string, number>> | null,
  more?: { group: string; cursor: string }
): URLSearchParams {
  const counts =
    rows ??
    Object.fromEntries(
      Object.entries(open).map(([id, isOpen]) => [id, isOpen ? ROWS_A_PAGE : 0])
    )
  const wanted = Object.entries(counts)
    .map(([id, count]) => `${id}:${Math.min(count, MOST_ROWS)}`)
    .join(",")
  return new URLSearchParams({
    by,
    ...(kind !== "all" && { kind }),
    ...(isArchivedShown && { archived: "1" }),
    ...(more ?? (wanted !== "" && { rows: wanted })),
  })
}

/** Adds the next rows of one group. */
export const withMore = (
  shown: SessionsShown,
  { groups: [more] }: SessionsShown
): SessionsShown => ({
  ...shown,
  groups: shown.groups.map((group) => {
    if (more === undefined || group.id !== more.id) return group
    const known = new Set(group.rows.map(({ kind, id }) => `${kind}.${id}`))
    return {
      ...more,
      rows: [
        ...group.rows,
        ...more.rows.filter(({ kind, id }) => !known.has(`${kind}.${id}`)),
      ],
    }
  }),
})

/**
 * The newest answer in place of the one before. It brings at most `MOST_ROWS` of a group, so what
 * was loaded beyond them stays below.
 */
export function refreshed(
  before: SessionsShown | null,
  now: SessionsShown
): SessionsShown {
  return {
    ...now,
    groups: now.groups.map((group) => {
      const held = before?.groups.find(({ id }) => id === group.id)
      if (!held || group.rows.length < MOST_ROWS) return group
      const last = group.rows.at(-1)
      const older = held.rows.filter(
        (row) =>
          last !== undefined &&
          row.updatedTs < last.updatedTs &&
          !group.rows.some(({ kind, id }) => kind === row.kind && id === row.id)
      )
      return older.length === 0
        ? group
        : { ...group, rows: [...group.rows, ...older], next: held.next }
    }),
  }
}
