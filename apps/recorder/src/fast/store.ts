/** The fast feeds' own folder in the recorder's stores, with manifests of its own. */
import { ROOT } from "../format"
import type { FileStore } from "../stores"

const INSIDE = `${ROOT}/fast/`

/** `recordings/<day>/...` of the fast feeds lies at `recordings/fast/<day>/...`, so the two processes never write one file. */
export function fastStore(store: FileStore): FileStore {
  const there = (name: string): string => {
    if (!name.startsWith(`${ROOT}/`))
      throw new Error(`not a name of a recording: ${name}`)
    return INSIDE + name.slice(ROOT.length + 1)
  }
  return {
    kind: store.kind,
    label: `${store.label}, fast feeds`,
    putFile: (name, path) => store.putFile(there(name), path),
    put: (name, body) => store.put(there(name), body),
    read: (name) => store.read(there(name)),
    checksum: (name) => store.checksum(there(name)),
    list: async (prefix) =>
      (await store.list(there(prefix))).map(
        (name) => `${ROOT}/${name.slice(INSIDE.length)}`
      ),
    remove: (names) => store.remove(names.map(there)),
  }
}
