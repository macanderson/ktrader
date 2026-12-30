/**
 * The folder of the bot's journal on the machine's own disk. A file is there in
 * full or not at all, and once `write` has answered it survives a loss of power:
 * the file is flushed, moved into place, and then its folder is flushed.
 */
import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises"
import { dirname, join } from "node:path"

export interface JournalFiles {
  /** Null when there is none. */
  read(name: string): Promise<string | null>
  write(name: string, text: string): Promise<void>
  /** The names of the files in one folder. */
  list(folder: string): Promise<string[]>
  remove(name: string): Promise<void>
}

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT"

async function flushFolder(path: string): Promise<void> {
  const folder = await open(path, "r")
  try {
    await folder.sync()
  } finally {
    await folder.close()
  }
}

export function journalFiles(root: string): JournalFiles {
  const made = new Set<string>()
  /** Makes a folder and all above it up to the root, each known to the disk. */
  const make = async (folder: string): Promise<void> => {
    if (made.has(folder)) return
    await mkdir(folder, { recursive: true, mode: 0o700 })
    for (let at = folder; at.length > root.length; at = dirname(at))
      await flushFolder(dirname(at))
    made.add(folder)
  }
  return {
    async read(name) {
      try {
        return await readFile(join(root, name), "utf8")
      } catch (error) {
        if (isMissing(error)) return null
        throw error
      }
    },
    async write(name, text) {
      const path = join(root, name)
      const folder = dirname(path)
      await make(folder)
      // One process writes one file, one write after the other, so this name is its own.
      const temporary = `${path}.tmp`
      const file = await open(temporary, "w", 0o600)
      try {
        await file.writeFile(text)
        await file.sync()
      } finally {
        await file.close()
      }
      await rename(temporary, path)
      await flushFolder(folder)
    },
    async list(folder) {
      try {
        return (await readdir(join(root, folder), { withFileTypes: true }))
          .filter((entry) => entry.isFile())
          .map(({ name }) => name)
      } catch (error) {
        if (isMissing(error)) return []
        throw error
      }
    },
    remove: (name) => rm(join(root, name), { force: true }),
  }
}
