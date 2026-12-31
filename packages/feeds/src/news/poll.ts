/**
 * Reads the news sources that are due and merges what is new. For the server:
 * browsers may not read most of them.
 */
import { createHash } from "node:crypto"

import type { CalendarEvent, NewsItem, SourceStatus } from "@ktrader/core"

import { isKind } from "../calendar/event"
import {
  explain,
  getText,
  SourceError,
  userAgentFor,
  type Fetch,
} from "../http"
import { NEWS_SOURCES, type NewsSource } from "./sources"

/** What we remember about one source between two reads. */
interface SourceMemory {
  items: NewsItem[]
  okTs: number | null
  error: string | null
  /** Failures in a row, and the moment before which we leave the source alone. */
  failures: number
  nextTs: number
  /** Sent back to the source, which answers in a few bytes when nothing changed. */
  etag: string | null
  lastModified: string | null
}

/** Plain JSON, so it can be kept anywhere between two polls. Start with an empty object. */
export type NewsState = Partial<Record<string, SourceMemory>>

export interface NewsPoll {
  /** Newest first. An item can be hours old when we first see it: compare `ts` with `seenTs`. */
  items: NewsItem[]
  statuses: SourceStatus[]
  /** Pass it to the next poll. */
  state: NewsState
}

export interface PollOptions {
  now: number
  /** The calendar. The office behind an event is asked more often right after it. */
  events?: readonly CalendarEvent[]
  /** The owner's email address. Only the sites that ask for one are told (`userAgentFor`). */
  contact?: string
  fetch?: Fetch
  sources?: readonly NewsSource[]
}

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const KEEP_MS = 2 * DAY
const KEEP_ITEMS = 200
/** What was going on this long ago says little about now. */
const ONGOING_MS = 15 * MINUTE

/** Right after a scheduled event its office is asked this often, until the news is there or this much time is over. */
const EXPECTING_EVERY = 30 * SECOND
const EXPECTING_MS = 10 * MINUTE

/** The same headline again within this time is the same story. */
const REPEAT_MS = 12 * HOUR

const NEVER_READ: SourceMemory = {
  items: [],
  okTs: null,
  error: null,
  failures: 0,
  nextTs: 0,
  etag: null,
  lastModified: null,
}

/** Asks only the sources that are due, so call it as often as you like, but one call at a time. */
export async function pollNews(
  state: NewsState,
  { now, events = [], contact, fetch, sources = NEWS_SOURCES }: PollOptions
): Promise<NewsPoll> {
  const known = sources.map((source) => ({
    source,
    memory: { ...NEVER_READ, ...state[source.id] },
  }))
  const waiting = known
    .filter(({ source, memory }) => dueAt(source, memory, events, now) <= now)
    .sort((a, b) => a.memory.nextTs - b.memory.nextTs)
  // One question per site, because some refuse visitors who send several at once.
  // The rest wait for the next poll.
  const asked = new Map<string, NewsSource>()
  for (const { source } of waiting) {
    const { host } = new URL(source.url)
    if (!asked.has(host)) asked.set(host, source)
  }
  const chosen = new Set(asked.values())

  const read = await Promise.all(
    known.map(async ({ source, memory }) => {
      const latest = chosen.has(source)
        ? await readSource(source, memory, { now, contact, fetch })
        : memory
      return {
        source,
        memory: {
          ...latest,
          items: stillCurrent(source, latest, now),
          // With its items gone, "nothing changed" would no longer say what is going on.
          ...(isForgotten(source, latest, now) && {
            etag: null,
            lastModified: null,
          }),
        },
      }
    })
  )
  return {
    items: dropRepeats(read.flatMap(({ memory }) => memory.items))
      .sort((a, b) => b.ts - a.ts)
      .slice(0, KEEP_ITEMS),
    statuses: read.map(({ source: { id, label }, memory }) => ({
      id,
      label,
      okTs: memory.okTs,
      error: memory.error,
    })),
    state: Object.fromEntries(
      read.map(({ source, memory }) => [source.id, memory])
    ),
  }
}

function dueAt(
  source: NewsSource,
  { items, nextTs, okTs, failures }: SourceMemory,
  events: readonly CalendarEvent[],
  now: number
): number {
  const isExpecting = events.some(
    (event) =>
      source.publishes?.some((kind) => isKind(event, kind)) &&
      event.ts <= now &&
      now < event.ts + EXPECTING_MS &&
      !items.some(({ ts }) => ts >= event.ts)
  )
  return isExpecting && okTs !== null && failures === 0
    ? Math.min(nextTs, okTs + EXPECTING_EVERY)
    : nextTs
}

async function readSource(
  source: NewsSource,
  memory: SourceMemory,
  {
    now,
    contact,
    fetch,
  }: { now: number; contact: string | undefined; fetch: Fetch | undefined }
): Promise<SourceMemory> {
  const headers: Record<string, string> = {
    "User-Agent": userAgentFor(source.url, contact),
  }
  if (memory.etag !== null) headers["If-None-Match"] = memory.etag
  if (memory.lastModified !== null)
    headers["If-Modified-Since"] = memory.lastModified
  try {
    const { url, maxBytes } = source
    const answer = await getText(url, { fetch, headers, maxBytes })
    const success = {
      okTs: now,
      error: null,
      failures: 0,
      nextTs: now + source.everyMs,
    }
    if (!answer.changed) return { ...memory, ...success }
    return {
      ...success,
      items: update(source, memory.items, source.read(answer.body, now)),
      etag: answer.headers.get("etag"),
      lastModified: answer.headers.get("last-modified"),
    }
  } catch (error) {
    const failures = memory.failures + 1
    const wait = Math.min(source.everyMs * 2 ** failures, HOUR)
    const asked = error instanceof SourceError ? error.retryAfterMs : 0
    return {
      ...memory,
      error: explain(error),
      failures,
      nextTs: now + Math.max(wait, Math.min(asked, DAY)),
    }
  }
}

/** Adds what is new. An item we know keeps the times of its first appearance. */
function update(
  source: NewsSource,
  known: readonly NewsItem[],
  listed: readonly NewsItem[]
): NewsItem[] {
  const items = new Map(known.map((item) => [item.id, item]))
  const latest = listed.map((item) => {
    const id = `${source.id}:${shortHash(item.id)}`
    const { ts, seenTs } = items.get(id) ?? item
    return { ...item, id, ts, seenTs }
  })
  if (source.ongoing) return latest
  for (const item of latest) items.set(item.id, item)
  return [...items.values()]
}

/** Whether a source of what is going on has been silent for too long to go by. */
const isForgotten = (
  source: NewsSource,
  { okTs }: SourceMemory,
  now: number
): boolean => source.ongoing === true && now - (okTs ?? 0) > ONGOING_MS

function stillCurrent(
  source: NewsSource,
  memory: SourceMemory,
  now: number
): NewsItem[] {
  const { items } = memory
  if (source.ongoing) return isForgotten(source, memory, now) ? [] : items
  return items.filter((item) => now - item.ts <= KEEP_MS)
}

/** The same headline from two publishers is one story. Whoever published first keeps it. */
function dropRepeats(items: readonly NewsItem[]): NewsItem[] {
  const published = new Map<string, number>()
  return [...items]
    .sort((a, b) => a.ts - b.ts)
    .filter(({ title, ts }) => {
      const words = title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
      const story = words.join(" ")
      if (ts - (published.get(story) ?? -Infinity) < REPEAT_MS) return false
      published.set(story, ts)
      return true
    })
}

function shortHash(text: string): string {
  return createHash("sha256").update(text).digest("base64url").slice(0, 12)
}
