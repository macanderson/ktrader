import { existsSync, readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"

import manifest from "../app/manifest"
import { PUBLIC_FILES, START_SCREENS } from "./public-files"

const folder = (path: string) =>
  fileURLToPath(new URL(`../${path}`, import.meta.url))
const inPublic = readdirSync(folder("public"), {
  recursive: true,
  withFileTypes: true,
})
  .filter((entry) => entry.isFile())
  .map((entry) =>
    `${entry.parentPath}/${entry.name}`.replace(/^.*\/public\/+/, "/")
  )

it("lists every file in the public folder, so that none is stuck behind the lock", () => {
  expect(inPublic.filter((file) => !PUBLIC_FILES.has(file))).toEqual([])
})

it("lists no file that is not there", () => {
  const there = (file: string) =>
    file === "/manifest.webmanifest" ||
    inPublic.includes(file) ||
    existsSync(folder(`app${file}`))
  expect([...PUBLIC_FILES].filter((file) => !there(file))).toEqual([])
})

it("has every picture that the manifest and the start screens name", () => {
  const { icons = [], shortcuts = [] } = manifest()
  const named = [
    ...icons,
    ...shortcuts.flatMap((shortcut) => shortcut.icons ?? []),
  ].map(({ src }) => src)
  expect(named).toHaveLength(11)
  for (const file of [...named, ...START_SCREENS.map(({ url }) => url)])
    expect(inPublic, file).toContain(file)
})
