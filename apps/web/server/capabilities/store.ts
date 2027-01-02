/**
 * Where the log of what agents changed is kept, for each account in file storage.
 *
 * `approvals.json` is the list of the newest. `changes/` beside it is the record: pages of
 * `FILED_AT_ONCE` older entries. A page is written once, and nothing here changes one or
 * removes it.
 */
import {
  type Approval,
  type Approvals,
  OVER_AFTER_MS,
  parseApprovals,
  toFile,
} from "@ktrader/capabilities/approval"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { tenantFolder } from "@ktrader/db/tenant-documents"
import { jsonDocument, updateDocument } from "@ktrader/db/documents"

import { isNewestFirst, momentOf, newestFirst } from "../newest-first"

const folderOf = (viewer: Viewer): string => tenantFolder("agent", viewer)
const nameOf = (viewer: Viewer): string => `${folderOf(viewer)}approvals.json`
const documentOf = (viewer: Viewer) =>
  jsonDocument(nameOf(viewer), parseApprovals)

const recordOf = (viewer: Viewer): string => `${folderOf(viewer)}changes/`
const pageOf = (viewer: Viewer, page: string) =>
  jsonDocument(`${recordOf(viewer)}${page}.json`, parseApprovals)

const damaged = (name: string): Error =>
  new Error(
    `The list of changes cannot be read. Repair ${name} in file storage, or move it away.`
  )

/** Rejects when the store does not answer or the list is damaged: then no change can be written down, and none is made. */
export async function readApprovals(
  store: DocumentStore,
  viewer: Viewer
): Promise<Approvals> {
  const { value, etag } = await documentOf(viewer).load(store)
  if (value === null && etag !== null) throw damaged(nameOf(viewer))
  return value ?? []
}

/** `change` may run more than once. It answers null to leave the list as it is. */
export const changeApprovals = (
  store: DocumentStore,
  viewer: Viewer,
  change: (approvals: Approvals) => Approvals | null
): Promise<void> =>
  updateDocument(store, documentOf(viewer), (saved, isDamaged) => {
    if (isDamaged) throw damaged(nameOf(viewer))
    return change(saved ?? [])
  })

export const approvalWith = (
  approvals: Approvals,
  id: string
): Approval | null => approvals.find((one) => one.id === id) ?? null

/**
 * Moves the oldest entries that are over from the list into the record, once there are many.
 * An entry leaves the list only after it was read back from the record. When this stops
 * half-way it is in both, and never in none.
 */
export async function fileOld(
  store: DocumentStore,
  viewer: Viewer,
  now: number
): Promise<void> {
  const old = toFile(await readApprovals(store, viewer), now)
  const last = old.at(-1)
  if (!last) return
  const name = newestFirst(last.askedTs, last.id)
  const page = pageOf(viewer, name)
  await page.replace(store, old, null)
  // Another call can have written this page a moment ago, with other entries on it.
  const { value } = await page.load(store)
  if (value === null) throw damaged(`${recordOf(viewer)}${name}.json`)
  const onPage = new Set(value.map(({ id }) => id))
  await changeApprovals(store, viewer, (approvals) =>
    approvals.filter(({ id }) => !onPage.has(id))
  )
}

export interface ChangesPage {
  /** Oldest first, as they were written. */
  approvals: Approvals
  /** The page before this one. Null when there is none. */
  older: string | null
}

/** The page of the record called `page`, or the list when that is null. Null when there is no such page. */
export async function readChanges(
  store: DocumentStore,
  viewer: Viewer,
  page: string | null
): Promise<ChangesPage | null> {
  // Before the names: what is filed in between is then shown twice and not left out.
  const approvals =
    page === null
      ? await readApprovals(store, viewer)
      : await readPage(store, viewer, page)
  if (approvals === null) return null
  return { approvals, older: await pageBefore(store, viewer, page) }
}

/**
 * The changes that were asked for from one moment to another, oldest first. However long the
 * record is, it reads only the pages that can hold one: a page is named after its last entry,
 * so it begins about where the next older one ends.
 */
export async function changesBetween(
  store: DocumentStore,
  viewer: Viewer,
  from: number,
  to: number
): Promise<Approval[]> {
  // Before the names, as in `readChanges`.
  const list = await readApprovals(store, viewer)
  const folder = recordOf(viewer)
  const names: string[] = []
  let next: string | null = null
  do {
    const found = await store.list(folder, next)
    for (const { name } of found.documents)
      names.push(name.slice(folder.length).replace(/\.json$/, ""))
    next = found.next
  } while (next !== null && momentOf(names.at(-1) ?? "") >= from)
  const pages = names.filter((name, n) => {
    const older = names[n + 1]
    return (
      momentOf(name) >= from &&
      // One that nobody finished is filed when it is over, so behind later ones.
      (older === undefined || momentOf(older) <= to + OVER_AFTER_MS)
    )
  })
  const filed = await Promise.all(
    pages.map(async (page) => (await readPage(store, viewer, page)) ?? [])
  )
  // The same one stands on the list and on a page while it is filed.
  const found = new Map(
    [...filed.flat(), ...list]
      .filter(({ askedTs }) => askedTs >= from && askedTs <= to)
      .map((one) => [one.id, one])
  )
  return [...found.values()].sort((a, b) => a.askedTs - b.askedTs)
}

/** Pages of the record that are read at the same time. */
const PAGES_AT_ONCE = 6

/**
 * The newest changes that were asked for up to `until`, newest first, `most` at the most. It
 * reads the record from its newest page on and stops once no older page can hold one of them.
 * @param keep Whether a change counts. The others take no room.
 */
export async function newestChanges(
  store: DocumentStore,
  viewer: Viewer,
  {
    until,
    most,
    keep,
  }: { until: number; most: number; keep(one: Approval): boolean }
): Promise<Approval[]> {
  // Before the names, as in `readChanges`.
  const list = await readApprovals(store, viewer)
  const folder = recordOf(viewer)
  const names: string[] = []
  let next: string | null = null
  do {
    const found = await store.list(folder, next)
    for (const { name } of found.documents)
      names.push(name.slice(folder.length).replace(/\.json$/, ""))
    next = found.next
  } while (next !== null)
  // A page whose next older one ends after `until` holds nothing from before it, except one
  // that nobody finished: that is filed when it is over.
  const pages = names.filter((_, n) => {
    const older = names[n + 1]
    return older === undefined || momentOf(older) <= until + OVER_AFTER_MS
  })
  const found = new Map<string, Approval>()
  const add = (approvals: Approvals): void => {
    for (const one of approvals)
      if (one.askedTs <= until && keep(one)) found.set(one.id, one)
  }
  const newest = (): Approval[] =>
    [...found.values()].sort((a, b) => b.askedTs - a.askedTs).slice(0, most)
  add(list)
  for (let at = 0; at < pages.length; at += PAGES_AT_ONCE) {
    const some = pages.slice(at, at + PAGES_AT_ONCE)
    const last = newest()[most - 1]
    // A page is named after its last entry, so it and all after it are older than that.
    if (last && momentOf(some[0] ?? "") < last.askedTs) break
    for (const page of await Promise.all(
      some.map((name) => readPage(store, viewer, name))
    ))
      add(page ?? [])
  }
  // Once more, so that the list wins over a page that the same change was just filed on.
  add(list)
  return newest()
}

async function readPage(
  store: DocumentStore,
  viewer: Viewer,
  page: string
): Promise<Approvals | null> {
  if (!isNewestFirst(page)) return null
  const { value, etag } = await pageOf(viewer, page).load(store)
  if (value === null && etag !== null)
    throw damaged(`${recordOf(viewer)}${page}.json`)
  return value
}

/** The page that comes after `page` in the order of the names, so the next older one. */
async function pageBefore(
  store: DocumentStore,
  viewer: Viewer,
  page: string | null
): Promise<string | null> {
  const folder = recordOf(viewer)
  let next: string | null = null
  do {
    const found = await store.list(folder, next)
    for (const { name } of found.documents) {
      const other = name.slice(folder.length).replace(/\.json$/, "")
      if (page === null || other > page) return other
    }
    next = found.next
  } while (next !== null)
  return null
}
