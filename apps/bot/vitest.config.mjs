import { readFileSync } from "node:fs"
import { relative } from "node:path"
import { fileURLToPath, URL } from "node:url"
import { shareOut } from "@ktrader/share-out"
import { defineConfig } from "vitest/config"
import { BaseSequencer } from "vitest/node"

const HERE = fileURLToPath(new URL(".", import.meta.url))
/** How long each file takes: .github/ci/measure.mjs. A file that is not there counts as DEFAULT. */
const SECONDS = JSON.parse(
  readFileSync(new URL("test-seconds.json", import.meta.url), "utf8")
)
const DEFAULT = 5

/**
 * `--shard=1/3` gives a third of the time, where vitest gives a third of the files. The longest
 * files start first, so that no machine ends with one long file and two idle processors.
 */
class ByTime extends BaseSequencer {
  /** @param {import("vitest/node").TestSpecification} file */
  #of(file) {
    const name = relative(HERE, file.moduleId).replaceAll("\\", "/")
    return { name, seconds: SECONDS[name] ?? DEFAULT }
  }
  /** @param {import("vitest/node").TestSpecification[]} files */
  async shard(files) {
    const { index, count } = this.ctx.config.shard ?? { index: 1, count: 1 }
    return shareOut(files, (file) => this.#of(file), count)[index - 1] ?? []
  }
  /** @param {import("vitest/node").TestSpecification[]} files */
  async sort(files) {
    return shareOut(files, (file) => this.#of(file), 1).flat()
  }
}

export default defineConfig({
  test: {
    setupFiles: [
      fileURLToPath(
        new URL("../../scripts/tests-stay-here.mjs", import.meta.url)
      ),
    ],
    sequence: { sequencer: ByTime },
    // The mock exchange is a real server on this computer, and other work shares the machine.
    testTimeout: 60_000,
  },
})
