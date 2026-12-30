/**
 * The command line. It knows no capability by name: it reads the list from the web app and
 * sends the input there, so a new capability is a new command at once. A change is only
 * asked for. There is no command that approves one, and the token could not.
 */
import { flagOf, inputFrom, type Schema, typesOf, UsageError } from "./flags"

interface Listed {
  name: string
  title: string
  description: string
  effect: "read" | "run" | "approve"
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

const HELP = `ktrader <command> [--flag value]

  ktrader help              every command
  ktrader help <command>    what one takes
  ktrader <command> --json '{"side":"paper"}'

Settings: KTRADER_URL, the address of your ktrader, and KTRADER_TOKEN, the value
of AGENT_ACCESS_TOKEN there. Answers are JSON.
Exit code: 0 done, 1 failed, 2 wrong use, 3 waits for your approval in the app.`

/** Something that the person can put right. The message says how. */
class Problem extends Error {}

const plural = (types: string[]): string =>
  types.map((type) => (type === "null" ? "none" : type)).join(" or ")

function describe({ name, title, description, effect, input }: Listed): string {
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
    ...(effect === "approve"
      ? ["This only asks. You approve it in the app."]
      : []),
    ...flags,
  ].join("\n")
}

export async function run(
  words: readonly string[],
  { env, fetch: send, out, err }: Surroundings
): Promise<number> {
  async function ask(path: string, body?: unknown): Promise<unknown> {
    const url = env.KTRADER_URL?.trim()
    const token = env.KTRADER_TOKEN?.trim()
    if (!url || !token)
      throw new Problem("Set KTRADER_URL and KTRADER_TOKEN first.")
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
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "X-Ktrader-Client": "cli",
        },
        // A redirect could carry the token to somewhere else.
        redirect: "error",
        ...(body !== undefined && { body: JSON.stringify(body) }),
      })
    } catch {
      throw new Problem(`${base.host} did not answer.`)
    }
    const said = (await answer.json().catch(() => null)) as unknown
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
          ? `${HELP}\n\n${capabilities.map(({ name, title, effect }) => `  ${name.padEnd(22)}${title}${effect === "approve" ? " *" : ""}`).join("\n")}\n\n* waits for your approval in the app`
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
