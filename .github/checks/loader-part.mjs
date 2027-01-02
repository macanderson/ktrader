/**
 * One share of the loader's tests, for a machine of CI (.github/checks/lake.sh), because all of
 * them take twenty minutes and `go test` knows no shares:
 *
 *   node .github/checks/loader-part.mjs 1/2           the pattern for `go test -run`
 *   node .github/checks/loader-part.mjs 1/2 --list    the names of its tests
 *
 * It goes by apps/lake/test-seconds.json: how long a test takes. One that is not there counts
 * as DEFAULT. How to measure them again: .github/ci/measure.mjs.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import process from "node:process"

// By its path: this is outside the pnpm workspace, as the lake is.
import { partOf, shareOut } from "../../packages/share-out/share-out.mjs"

const LAKE = join(import.meta.dirname, "../../apps/lake")
/** Seconds of a test that nobody has measured. */
const DEFAULT = 5

/** Every test of the loader. */
export const loaderTests = () =>
  readdirSync(LAKE)
    .filter((name) => name.endsWith("_test.go"))
    .flatMap((name) => [
      ...readFileSync(join(LAKE, name), "utf8").matchAll(
        /^func (Test\w*)\(\w+ \*testing\.T\)/gm
      ),
    ])
    .map(([, name = ""]) => name)

if (process.argv[1] === import.meta.filename) {
  const [, , part, option] = process.argv
  const { index, count } = partOf(part)
  const seconds = JSON.parse(
    readFileSync(join(LAKE, "test-seconds.json"), "utf8")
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
