/** The most that is kept of what a server said when it refused. */
const MOST_LETTERS = 300

/**
 * What a server said when it refused, for the message of an error. It may repeat the key
 * that it got. The key goes before the text is cut: half a key would not be found any more.
 */
export const saidWithout = (
  key: string,
  said: string,
  most = MOST_LETTERS
): string =>
  (key === "" ? said : said.split(key).join("[hidden]")).slice(0, most)
