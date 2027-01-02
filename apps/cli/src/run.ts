/**
 * The command line. It knows no capability by name: it reads the list from the web app and
 * sends the input there, so a new capability is a new command at once. Every change
 * happens at once.
 */
import { flagOf, inputFrom, type Schema, typesOf, UsageError } from "./flags"
import { Problem } from "./problem"
import { BrokeOff, type Send } from "./send"
import { tokenOf } from "./token"
import { inWords } from "./words"

interface Listed {
  name: string
  title: string
  description: string
  input: Schema
}

export interface Surroundings {
  env: Readonly<Record<string, string | undefined>>
  /** The home folder, where the token may be. */
  home: string
  /** Whether a person reads the answer. A program gets JSON unless it asks for words. */
  isTerminal: boolean
  send: Send
  /** All that stands on the standard input, for `--json -`. */
  read?: () => Promise<string>
  out: (text: string) => void
  err: (text: string) => void
}

/** How it ends, for scripts. */
export const EXIT = { done: 0, failed: 1, usage: 2 } as const

/** The owner's own ktrader. Its address is public, on the page of the repository. */
const OWNERS = "https://api.ktrader.app"

const HELP = `ktrader <command> [--flag value]

  ktrader help              every command
  ktrader help <command>    what one takes
  ktrader <command> --json '{"bot":"paper"}'
  ktrader <command> --json -         the same from the standard input: a word of a command
                                     holds 128 KB at most
  ktrader <command> --output json    or words. Unless given: words in a terminal,
                                     JSON for a program

Every command happens at once, also with real money.
The token is the value of AGENT_ACCESS_TOKEN at the backend. Save it in ~/.config/ktrader/token,
which only you may read (chmod 600), or in the file that KTRADER_TOKEN_FILE names, or
set KTRADER_TOKEN. A cloud session needs none of them: its network adds the saved token.
KTRADER_AGENT names you in the record of changes. Unless given: the id of a cloud session, or cli.
KTRADER_URL only for another address than ${OWNERS}.
Exit code: 0 done, 1 failed, 2 wrong use.`

const NO_TOKEN = `ktrader does not know this caller. On your own computer, save the value of
AGENT_ACCESS_TOKEN at the backend in ~/.config/ktrader/token. In a cloud session, save it as a network
secret of the environment for this host. docs/agent.md says how.`

/** Vercel's own login stands before the whole site and answers in ktrader's place. */
const VERCEL_LOGIN = `Vercel's own login stands before this ktrader, and the request never got past it. In
Vercel, open the project's Settings, Deployment Protection, and add a secret under
Protection Bypass for Automation. On your own computer, set it as
VERCEL_AUTOMATION_BYPASS_SECRET. In a cloud session, save it as a network secret
with the header x-vercel-protection-bypass. docs/agent.md says how.`

/** Whoever reads only that it failed gives the command a second time: another order, another try of a backtest. */
const noAnswer = (host: string): Problem =>
  new Problem(
    `${host} broke off before the answer came. The command can still be at work there, or done. Look before you give it again: "ktrader help" lists the commands that read, and "ktrader help <command>" says where a long one keeps its result.`
  )

const plural = (types: string[]): string =>
  types.map((type) => (type === "null" ? "none" : type)).join(" or ")

/** Beside the input of every command, and never sent. `registry.test.ts` keeps the name free. */
const OUTPUT: Schema = {
  enum: ["json", "words"],
  description: "How the answer is printed.",
}

/** The server's word for a refusal, for a program. Once it sends a sentence as the reason, only `code` is one. */
const codeOf = ({
  code,
  reason,
}: Readonly<Record<string, unknown>>): string | undefined =>
  [code, reason].find(
    (word): word is string =>
      typeof word === "string" && /^[a-z][a-z0-9_]*$/.test(word)
  )

function describe({ name, title, description, input }: Listed): string {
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
  return [`${name}: ${title}`, description, ...flags].join("\n")
}

/** Who the record of changes says it was. Only letters that a header can hold. */
const agentIn = (env: Surroundings["env"]): string =>
  (env.KTRADER_AGENT?.trim() || env.CLAUDE_CODE_REMOTE_SESSION_ID || "")
    .replace(/[^\x20-\x7e]+/g, "")
    .trim()

export async function run(
  words: readonly string[],
  { env, home, isTerminal, send, read, out, err }: Surroundings
): Promise<number> {
  async function ask(path: string, body?: unknown): Promise<unknown> {
    const url = env.KTRADER_URL?.trim() || OWNERS
    const bypass = env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim()
    const base = URL.parse(url)
    const isHere =
      base?.hostname === "localhost" || base?.hostname === "127.0.0.1"
    // The token must not travel in the open.
    if (!base || (base.protocol !== "https:" && !isHere))
      throw new Problem("KTRADER_URL has to begin with https://.")
    const isCommand = body !== undefined
    const agent = agentIn(env)
    const token = await tokenOf(env, home)
    let answer: Response
    try {
      answer = await send(new URL(path, base), {
        method: isCommand ? "POST" : "GET",
        headers: {
          ...(token && { Authorization: `Bearer ${token}` }),
          ...(bypass && { "x-vercel-protection-bypass": bypass }),
          // Vercel then says that it stands before the site, and sends no page for people.
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Ktrader-Client": "cli",
          ...(agent && { "X-Ktrader-Agent": agent }),
        },
        ...(isCommand && { body: JSON.stringify(body) }),
      })
    } catch (error) {
      if (error instanceof BrokeOff && isCommand) throw noAnswer(base.host)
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
    const refusal = (said ?? {}) as Record<string, unknown>
    const { error } = refusal
    const code = codeOf(refusal)
    // Vercel says these in ktrader's place, such as 504 when the function was cut off.
    if (typeof error !== "string" && answer.status >= 502 && isCommand)
      throw noAnswer(base.host)
    throw new Problem(
      typeof error === "string"
        ? `${error}${code ? ` (${code})` : ""}`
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
      const widest = Math.max(...capabilities.map(({ name }) => name.length))
      out(
        rest[0] === undefined
          ? `${HELP}\n\n${capabilities.map(({ name, title }) => `  ${name.padEnd(widest + 2)}${title}`).join("\n")}`
          : describe(find(rest[0]))
      )
      return EXIT.done
    }
    const command = find(first)
    if (rest.includes("--help")) {
      out(describe(command))
      return EXIT.done
    }
    const at = rest.findIndex(
      (word, index) => word === "-" && rest[index - 1] === "--json"
    )
    if (at !== -1) rest[at] = (await read?.()) ?? ""
    const { output = isTerminal ? "words" : "json", ...input } = inputFrom(
      rest,
      {
        ...command.input,
        properties: { ...command.input.properties, output: OUTPUT },
      }
    )
    if (output !== "words" && output !== "json")
      throw new UsageError("--output takes json or words.")
    const { value } = (await ask(
      `/api/capabilities/${command.name}`,
      input
    )) as { value: unknown }
    out(output === "words" ? inWords(value) : JSON.stringify(value, null, 2))
    return EXIT.done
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
