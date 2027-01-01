/**
 * Which program a request with the token came from, for the record of who changed what.
 *
 * One token serves every program, so nobody can prove which one it was: the name is what the
 * program says of itself. It decides nothing. `may-call.ts` treats all of them alike.
 *
 * The app and the shepherd are one agent each, and their way in is their name (`agentOf`).
 */
import type { ChangeContext } from "./handler"

const LONGEST = 100
const clean = (said: string | null): string =>
  (said ?? "")
    .replace(/[^\w .:@/-]+/g, "")
    .trim()
    .slice(0, LONGEST)

/**
 * The name in `X-Ktrader-Agent`, or else the program's word in `User-Agent` without its
 * version, which an update changes. Nothing when it says neither.
 */
export function agentOfRequest({
  headers,
}: Request): Pick<ChangeContext, "agentId"> {
  const [program = ""] = (headers.get("user-agent") ?? "").split(/[\s/]/)
  const agentId = clean(headers.get("x-ktrader-agent")) || clean(program)
  return agentId === "" ? {} : { agentId }
}
