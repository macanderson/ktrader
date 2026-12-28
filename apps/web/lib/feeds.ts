import type { FeedHealth, FeedState } from "@ktrader/core"

const FROM_BAD_TO_GOOD: readonly FeedState[] = [
  "down",
  "delayed",
  "connecting",
  "live",
]

/** True while the page runs on the made-up market of the practice mode. */
export const isPractice = (feeds: readonly FeedHealth[]): boolean =>
  feeds.some(({ id }) => id === "practice")

/** The feed in the worst shape. One quiet source is enough to make a call doubtful. */
export const worstFeed = (feeds: readonly FeedHealth[]): FeedHealth | null =>
  FROM_BAD_TO_GOOD.map((state) =>
    feeds.find((feed) => feed.state === state)
  ).find((feed) => feed !== undefined) ?? null
