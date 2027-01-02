/**
 * One share of the loader's tests, for a machine of CI (.github/checks/lake.sh), because all of
 * them take twenty minutes and `go test` knows no shares:
 *
 *   node apps/lake/part.mjs 1/2           the pattern for `go test -run`
 *   node apps/lake/part.mjs 1/2 --list    the names of its tests
 *
 * It goes by test-seconds.json next to it: how long a test takes. One that is not there counts
 * as DEFAULT. How to measure them again: .github/ci/measure.mjs.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import process from "node:process"

// By its path: the lake is outside the pnpm workspace.
import { partOf, shareOut } from "../../packages/share-out/share-out.mjs"

const HERE = import.meta.dirname
/** Seconds of a test that nobody has measured. */
const DEFAULT = 5

/** Every test of the program in this folder. */
export const loaderTests = () =>
  readdirSync(HERE)
    .filter((name) => name.endsWith("_test.go"))
    .flatMap((name) => [
      ...readFileSync(join(HERE, name), "utf8").matchAll(
        /^func (Test\w*)\(\w+ \*testing\.T\)/gm
      ),
    ])
    .map(([, name = ""]) => name)

if (process.argv[1] === import.meta.filename) {
  const [, , part, option] = process.argv
  const { index, count } = partOf(part)
  const seconds = JSON.parse(
    readFileSync(join(HERE, "test-seconds.json"), "utf8")
  )
  const mine =
    shareOut(
      loaderTests(),
      (name) => ({ name, seconds: seconds[name] ?? DEFAULT }),
      count
    )[index - 1] ?? []
  if (mine.length === 0) throw new Error("This part has no test.")
  console.log(option === "--list" ? mine.join("\n") : `^(${mine.join("|")})$`)
}
