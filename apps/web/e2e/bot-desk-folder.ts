/** What the page's samples and the bot next to them both know. The built app loads this file, so it starts nothing. */
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Monday 28 December 2026, half past twenty-two minutes past two in the afternoon in New York. */
export const BOT_SAMPLE_NOW = Date.UTC(2026, 11, 28, 19, 22, 30)

/** Where the documents of a sample are, when a bot outside the web app writes them. */
export const deskFolder = (name: string): string =>
  join(tmpdir(), "ktrader-bot-samples", name)
