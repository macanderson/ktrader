/** One thing that the owner has to hear of once: an event, and no fault of a job that ends one day. */
export interface OwnerNews {
  /** Names the event and stays the same. The bots' server sends each one once by it. Letters, digits, dots and hyphens only. */
  id: string
  ts: number
  /** What the mail is about, in lower case behind "ktrader: ". */
  title: string
  text: string
}
