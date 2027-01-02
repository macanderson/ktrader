/** What the page for the super user works out from its rows before it shows them. */
import type { SharingOffer, SharingRow, SharingUser, StrategyUse } from "./api"

export const isShared = ({ offer }: Pick<SharingRow, "offer">): boolean =>
  offer !== null && (offer.isForAll || offer.users.length > 0)

/** The rows that are asked for, in the groups and the order that they came in. A group without one is left out. */
export function groupsOf(
  rows: readonly SharingRow[],
  { onlyShared, text }: { onlyShared: boolean; text: string }
): { group: string; rows: SharingRow[] }[] {
  const wanted = text.trim().toLowerCase()
  const groups = new Map<string, SharingRow[]>()
  for (const row of rows) {
    const { title, group, strategy, offer } = row
    if (onlyShared && !isShared(row)) continue
    if (
      ![title, group, strategy, offer?.name ?? ""].some((name) =>
        name.toLowerCase().includes(wanted)
      )
    )
      continue
    groups.set(group, [...(groups.get(group) ?? []), row])
  }
  return [...groups].map(([group, found]) => ({ group, rows: found }))
}

/** "Not shared", "All users", "Anna" or "3 users". */
export function sharedWords(
  offer: Pick<SharingOffer, "isForAll" | "users"> | null,
  users: readonly SharingUser[]
): string {
  if (offer?.isForAll) return "All users"
  const [first, ...more] = offer?.users ?? []
  if (first === undefined) return "Not shared"
  return more.length === 0
    ? (users.find(({ userId }) => userId === first)?.name ?? "1 user")
    : `${more.length + 1} users`
}

/** Those who trade it now, may do so, and would not have it any more. */
export const losingWith = (
  { usedBy, offer }: Pick<SharingRow, "usedBy" | "offer">,
  next: Pick<SharingOffer, "isForAll" | "users">
): StrategyUse[] =>
  offer === null || next.isForAll
    ? []
    : usedBy.filter(
        ({ userId }) =>
          (offer.isForAll || offer.users.includes(userId)) &&
          !next.users.includes(userId)
      )
