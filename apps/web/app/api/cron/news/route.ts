import { loadCalendar } from "@ktrader/feeds/calendar/load"
import { pollNews } from "@ktrader/feeds/news/poll"
import { runNews } from "@ktrader/live/jobs/news"

import { cronJob } from "../cron"

export const maxDuration = 60

/** Told only to the offices that refuse a reader without one. */
const contact = process.env.SOURCE_CONTACT

/** Every minute: reads the headlines and, a few times a day, the dates that are scheduled. */
export const GET = cronJob("news", maxDuration, (tools) =>
  runNews({
    ...tools,
    pollNews: (state, options) => pollNews(state, { ...options, contact }),
    loadCalendar: (options) => loadCalendar({ ...options, contact }),
  })
)
