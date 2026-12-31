/**
 * Where the token comes from: `KTRADER_TOKEN`, or else a file that only its owner can read. A file
 * stays out of the history of the shell and out of the environment of every other program.
 */
import { type FileHandle, open } from "node:fs/promises"
import path from "node:path"

import { Problem } from "./problem"

/** Below the home folder. Read when nothing else is set. */
export const TOKEN_FILE = path.join(".config", "ktrader", "token")

type Env = Readonly<Record<string, string | undefined>>

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT"

/** Null when none is set up, as in a cloud session, whose network adds the token by itself. */
export async function tokenOf(env: Env, home: string): Promise<string | null> {
  const given = env.KTRADER_TOKEN?.trim()
  if (given) return given
  const named = env.KTRADER_TOKEN_FILE?.trim()
  const file = named || path.join(home, TOKEN_FILE)
  let handle: FileHandle
  try {
    handle = await open(file, "r")
  } catch (error) {
    if (!named && isMissing(error)) return null
    throw new Problem(
      isMissing(error)
        ? `There is no file ${file}, which KTRADER_TOKEN_FILE names.`
        : `The token could not be read from ${file}. Check that the file is yours.`
    )
  }
  try {
    // Asked of the open file, so that no other one can take its place in between.
    const { mode } = await handle.stat()
    // Windows has no such bits, and says that everybody may read.
    if (process.platform !== "win32" && (mode & 0o077) !== 0)
      throw new Problem(
        `Other people on this computer can open ${file}, so ktrader does not use it. Run: chmod 600 "${file}"`
      )
    const token = (await handle.readFile("utf8")).trim()
    // A line break would end the header that carries it.
    if (token === "" || /\s/.test(token))
      throw new Problem(
        `${file} has to hold the token alone, on one line: the value of AGENT_ACCESS_TOKEN in Vercel.`
      )
    return token
  } catch (error) {
    if (error instanceof Problem) throw error
    throw new Problem(`The token could not be read from ${file}.`)
  } finally {
    await handle.close()
  }
}
