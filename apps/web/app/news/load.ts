/**
 * What the News page reads on the server: the document the news job keeps in
 * file storage. One read, a minute old at most.
 */
import type { DocumentStore } from "@ktrader/db"
import type { NewsPage } from "@ktrader/live/jobs/news"
import { loadNews } from "@ktrader/live/jobs/readers"

import type { MissingSetting } from "@ktrader/ui/kit/setup-notice"

export type NewsReading =
  | { state: "ready"; page: NewsPage }
  /** The job has not written anything that this deployment can read. */
  | { state: "empty" }
  /** File storage did not answer, or what it holds cannot be read. */
  | { state: "unreachable" }

/** Never rejects: a store that is down is something the page says, not a broken page. */
export async function readNews(store: DocumentStore): Promise<NewsReading> {
  try {
    const news = await loadNews(store)
    return news ? { state: "ready", page: news.page } : { state: "empty" }
  } catch {
    return { state: "unreachable" }
  }
}

export interface NewsNotice {
  title: string
  description: string
}

/**
 * What to say in place of the news, and what to do about it.
 *
 * @param missing The settings this deployment lacks, as `missingSettings` lists them.
 */
export function newsNotice(
  state: "empty" | "unreachable",
  missing: readonly Pick<MissingSetting, "id">[]
): NewsNotice {
  const lacks = (id: string): boolean =>
    missing.some((setting) => setting.id === id)
  if (state === "unreachable")
    return {
      title: "News could not be read",
      description:
        "File storage did not answer. Reload this page in a moment. Calls and live prices do not depend on it.",
    }
  if (lacks("storage"))
    return {
      title: "No news yet",
      description:
        "Headlines and scheduled releases are kept in file storage, and this server has none. Set DOCUMENTS_BUCKET on the server and restart it.",
    }
  if (lacks("jobs"))
    return {
      title: "No news yet",
      description:
        "A scheduled job collects headlines and scheduled releases, and it is switched off here. Set CRON_SECRET, then deploy again.",
    }
  return {
    title: "No news yet",
    description:
      "A scheduled job collects headlines and scheduled releases every minute. It has not written any yet. Reload this page in a minute.",
  }
}
