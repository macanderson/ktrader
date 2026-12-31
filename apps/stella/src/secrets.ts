/**
 * The keys, from AWS's Parameter Store. They are read again every minute, so a key that the
 * owner enters counts without a restart. None is ever written to the disk or to a log.
 *
 * | Name under the path          | What it is                                                   |
 * | ---------------------------- | ------------------------------------------------------------ |
 * | `STELLA_TOKEN`               | Opens the door. Terraform makes it                           |
 * | `ANTHROPIC_API_KEY`, ...     | A key of a model provider, by the name that Stella looks for |
 * | `GITHUB_APP_ID`              | The number of the GitHub App that Stella acts as             |
 * | `GITHUB_APP_KEY`             | Its private key, the whole .pem file                         |
 * | `env/<NAME>`                 | Anything else that the commands of a session may use         |
 */
import type { Command } from "./command"

/** Terraform makes each parameter with this in it, so that the owner only has to edit it. */
const UNSET = "-"

export interface Secrets {
  token: string | null
  /** By the name of the variable that Stella reads. */
  models: Readonly<Record<string, string>>
  app: { id: string; key: string } | null
  /** Handed to the commands that a session runs as well. */
  env: Readonly<Record<string, string>>
}

export const NO_SECRETS: Secrets = {
  token: null,
  models: {},
  app: null,
  env: {},
}

export async function readSecrets(
  run: Command,
  path: string,
  region: string
): Promise<Secrets> {
  const said = await run(
    "aws",
    [
      "ssm",
      "get-parameters-by-path",
      "--path",
      path,
      "--recursive",
      "--with-decryption",
      "--region",
      region,
      "--output",
      "json",
      "--query",
      "Parameters[].[Name,Value]",
    ],
    { timeoutMs: 30_000 }
  )
  const all = new Map(
    (JSON.parse(said) as [string, string][])
      .map(([name, value]): [string, string] => [
        name.slice(path.length).replace(/^\/+/, ""),
        value.trim(),
      ])
      .filter(([, value]) => value !== "" && value !== UNSET)
  )
  const id = all.get("GITHUB_APP_ID")
  const key = all.get("GITHUB_APP_KEY")
  const those = (keep: (name: string) => string | null) =>
    Object.fromEntries(
      [...all].flatMap(([name, value]) => {
        const kept = keep(name)
        return kept === null ? [] : [[kept, value]]
      })
    )
  return {
    token: all.get("STELLA_TOKEN") ?? null,
    models: those((name) => (/^[A-Z]+_API_KEY$/.test(name) ? name : null)),
    app: id && key ? { id, key } : null,
    env: those((name) => /^env\/([A-Z][A-Z0-9_]*)$/.exec(name)?.[1] ?? null),
  }
}
