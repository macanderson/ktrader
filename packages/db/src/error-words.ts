/**
 * The message of an error without the data that it was about. For every text that goes into a
 * document, an answer, a log or a page: whoever reads that may not know the rows of a table.
 * `sentenceOf` of `@ktrader/live`, `logError` of the web app and `reasonOf` of the bot use it.
 *
 * It imports nothing: Next.js builds `apps/web/instrumentation.ts` for a runtime without Node too,
 * so `package.json` opens this file there, and the rest of the package stays closed.
 */

/** Postgres's codes for a value it cannot use. Its message then quotes the value. */
const IS_ABOUT_A_VALUE = /^22/
/** Places for values in a row, of one row or of many. Their number tells how many rows a query was about. */
const PLACES = /\$\d+(?:[(),\s]|default|\$\d+)*\$\d+/g

/** Empty for an error whose message is no text, which anything that is thrown can have. */
export function errorWords(error: Error): string {
  const { message, code } = error as { message: unknown; code?: unknown }
  if (typeof message !== "string") return ""
  // Drizzle adds the values of a query to its message. They can be somebody's data.
  const known = message.startsWith("Failed query:")
    ? (message.split("\nparams:", 1)[0] ?? "").replace(PLACES, () => "$…")
    : message
  return typeof code === "string" && IS_ABOUT_A_VALUE.test(code)
    ? known.replace(/".*"/s, '"[value]"')
    : known
}
