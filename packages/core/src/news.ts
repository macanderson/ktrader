/** Things outside the market that can move Bitcoin: headlines as they break, and events known in advance. */

/** 1 background, 2 relevant, 3 can move Bitcoin within minutes. */
export type Impact = 1 | 2 | 3

export type NewsTopic =
  | "rates"
  | "inflation"
  | "jobs"
  | "regulation"
  | "exchange"
  | "network"
  | "options"
  | "politics"
  | "market"

export interface NewsItem {
  id: string
  /** When the source says it was published, and when we first saw it. */
  ts: number
  seenTs: number
  source: string
  title: string
  url: string
  impact: Impact
  topics: NewsTopic[]
}

export interface CalendarEvent {
  id: string
  ts: number
  title: string
  source: string
  url: string | null
  impact: Impact
  topic: NewsTopic
  /** Rules with "skip news" do not open trades between these times. */
  quietFrom: number
  quietTo: number
  /** False when the source gives only a day or an approximate time. */
  exact: boolean
}

export interface SourceStatus {
  id: string
  label: string
  /** Epoch ms of the last successful read. */
  okTs: number | null
  error: string | null
}
