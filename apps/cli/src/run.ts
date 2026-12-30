/**
 * The command line. It knows no capability by name: it reads the list from the web app and
 * sends the input there, so a new capability is a new command at once. A change to a bot
 * happens at once, and one marked with a star is only asked for. There is no command that
 * approves one, and the token could not.
 */
import { flagOf, inputFrom, type Schema, typesOf, UsageError } from "./flags"

interface Listed {
  name: string
  title: string
  description: string
  asksFirst: boolean
  input: Schema
}

export interface Surroundings {
  env: Readonly<Record<string, string | undefined>>
  fetch: typeof fetch
  out: (text: string) => void
  err: (text: string) => void
}

/** How it ends, for scripts. */
export const EXIT = { done: 0, failed: 1, usage: 2, asked: 3 } as const

/** The owner's own ktrader. Its address is public, on the page of the repository. */
const OWNERS = "https://ktrader-alpha.vercel.app"

const HELP = `ktrader <command> [--flag value]

  ktrader help              every command
  ktrader help <command>    what one takes
  ktrader <command> --json '{"side":"paper"}'

Commands for the bots happen at once, also with real money.
Settings: KTRADER_TOKEN, the value of AGENT_ACCESS_TOKEN in Vercel. A cloud session
leaves it out: its network adds the saved token. KTRADER_URL only for another
address than ${OWNERS}. Answers are JSON.
Exit code: 0 done, 1 failed, 2 wrong use, 3 waits for your approval in the app.`

const NO_TOKEN = `ktrader does not know this caller. On your own computer, set KTRADER_TOKEN to the
value of AGENT_ACCESS_TOKEN in Vercel. In a cloud session, save it as a network
secret of the environment for this host. docs/agent.md says how.`

/** Vercel's own login stands before the whole site and answers in ktrader's place. */
const VERCEL_LOGIN = `Vercel's own login stands before this ktrader, and the request never got past it. In
Vercel, open the project's Settings, Deployment Protection, and add a secret under
Protection Bypass for Automation. On your own computer, set it as
VERCEL_AUTOMATION_BYPASS_SECRET. In a cloud session, save it as a network secret
with the header x-vercel-protection-bypass. docs/agent.md says how.`

/** Something that the person can put right. The message says how. */
class Problem extends Error {}

const plural = (types: string[]): string =>
  types.map((type) => (type === "null" ? "none" : type)).join(" or ")

function describe({
  name,
  title,
  description,
  asksFirst,
  input,
}: Listed): string {
  const required = new Set(input.required ?? [])
  const flags = Object.entries(input.properties ?? {}).map(([key, one]) =>
    [
      `  ${flagOf(key)}`,
      one.enum ? one.enum.join(" | ") : plural(typesOf(one)),
      required.has(key)
        ? "(needed)"
        : one.default === undefined
          ? ""
          : `(${JSON.stringify(one.default)} unless given)`,
      one.description ?? "",
    ]
      .filter(Boolean)
      .join("  ")
  )
  return [
    `${name}: ${title}`,
    description,
    ...(asksFirst ? ["This only asks. You approve it in the app."] : []),
    ...flags,
  ].join("\n")
}

export async function run(
  words: readonly string[],
  { env, fetch: send, out, err }: Surroundings
): Promise<number> {
  async function ask(path: string, body?: unknown): Promise<unknown> {
    const url = env.KTRADER_URL?.trim() || OWNERS
    const token = env.KTRADER_TOKEN?.trim()
    const bypass = env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim()
    const base = URL.parse(url)
    const isHere =
      base?.hostname === "localhost" || base?.hostname === "127.0.0.1"
    // The token must not travel in the open.
    if (!base || (base.protocol !== "https:" && !isHere))
      throw new Problem("KTRADER_URL has to begin with https://.")
    let answer: Response
    try {
      answer = await send(new URL(path, base), {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(token && { Authorization: `Bearer ${token}` }),
          ...(bypass && { "x-vercel-protection-bypass": bypass }),
          // Vercel then says that it stands before the site, and sends no page for people.
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Ktrader-Client": "cli",
        },
        // A redirect could carry the token to somewhere else.
        redirect: "error",
        ...(body !== undefined && { body: JSON.stringify(body) }),
      })
    } catch {
      throw new Problem(
        `${base.host} did not answer. In a cloud session, its network has to allow this host.`
      )
    }
    const said = (await answer.json().catch(() => null)) as unknown
    if (answer.status === 401)
      throw new Problem(
        typeof said === "object" && said !== null && "protection" in said
          ? VERCEL_LOGIN
          : NO_TOKEN
      )
    if (answer.ok && said !== null) return said
    const error = (said as { error?: unknown } | null)?.error
    throw new Problem(
      typeof error === "string"
        ? error
        : `${base.host} answered with ${answer.status}.`
    )
  }

  const [first, ...rest] = words
  try {
    if (first === undefined || first === "--help" || first === "-h") {
      out(HELP)
      return first === undefined ? EXIT.usage : EXIT.done
    }
    const { capabilities } = (await ask("/api/capabilities")) as {
      capabilities: Listed[]
    }
    const find = (word: string): Listed => {
      const found = capabilities.find(
        ({ name }) => name === word.replaceAll("-", "_")
      )
      if (!found)
        throw new UsageError(
          `There is no command ${word}. "ktrader help" lists them all.`
        )
      return found
    }
    if (first === "help") {
      out(
        rest[0] === undefined
          ? `${HELP}\n\n${capabilities.map(({ name, title, asksFirst }) => `  ${name.padEnd(22)}${title}${asksFirst ? " *" : ""}`).join("\n")}\n\n* waits for your approval in the app`
          : describe(find(rest[0]))
      )
      return EXIT.done
    }
    const command = find(first)
    if (rest.includes("--help")) {
      out(describe(command))
      return EXIT.done
    }
    const answer = (await ask(
      `/api/capabilities/${command.name}`,
      inputFrom(rest, command.input)
    )) as { kind: "done"; value: unknown } | { kind: "asked"; approval: object }
    if (answer.kind === "done") {
      out(JSON.stringify(answer.value, null, 2))
      return EXIT.done
    }
    out(JSON.stringify(answer.approval, null, 2))
    err(
      "Nothing has happened yet. Open the agent in ktrader and approve it there within 10 minutes."
    )
    return EXIT.asked
  } catch (error) {
    if (error instanceof UsageError) {
      err(error.message)
      return EXIT.usage
    }
    if (error instanceof Problem) {
      err(error.message)
      return EXIT.failed
    }
    throw error
  }
}
