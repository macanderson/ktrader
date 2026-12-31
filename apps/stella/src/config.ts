/** What the machine tells the server at its start. terraform/live/stella/stella.sh.tpl writes it. */
export interface Config {
  /**
   * The disk that outlives the machine: checkouts, what was said, Stella's own memory. A short
   * path: Stella takes messages through a socket below `home`, and the whole path of a socket
   * may have 107 letters. With a longer one a message waits for the next turn.
   */
  dir: string
  /** Gone after a restart, never on the disk: the sign-in to GitHub. */
  runDir: string
  /** The door behind CloudFront. It asks for the token. */
  port: number
  /** A door for the sessions themselves, on this machine only and without a token. */
  localPort: number
  /** Where stella-serve listens: the engine of the in-app agent. */
  engine: { host: string; port: number }
  /** How many sessions work at the same time. More wait for a place. */
  atOnce: number
  /** Where the secrets are in AWS's Parameter Store. */
  parameters: string
  /** Whose repositories may bring hooks, tools and rules of their own. Any other checkout is only read. */
  trusted: readonly string[]
  region: string
  /** What every command of a session starts with: it hands the work to a user who can read none of the keys above. */
  as: readonly string[]
  /** One settings file for each effort, `<effort>.toml`. */
  efforts: string
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const need = (name: string): string => {
    const value = env[name]?.trim()
    if (!value) throw new Error(`${name} is not set.`)
    return value
  }
  const whole = (name: string): number => {
    const value = Number(need(name))
    if (!Number.isInteger(value) || value < 1)
      throw new Error(`${name} has to be a whole number above 0.`)
    return value
  }
  return {
    dir: need("CODING_DIR"),
    runDir: need("CODING_RUN_DIR"),
    port: whole("CODING_PORT"),
    localPort: whole("CODING_LOCAL_PORT"),
    engine: { host: "127.0.0.1", port: whole("CODING_ENGINE_PORT") },
    atOnce: whole("CODING_AT_ONCE"),
    parameters: need("CODING_PARAMETERS"),
    trusted: need("CODING_TRUSTED")
      .split(",")
      .map((owner) => owner.trim().toLowerCase()),
    region: need("AWS_REGION"),
    as: need("CODING_AS").split(" "),
    efforts: need("CODING_EFFORTS"),
  }
}
