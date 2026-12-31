/** .claude/workflows/deliver-ktrader.js with made-up agents: every lane is given back. */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"

const FILE = new URL(
  "../../.claude/workflows/deliver-ktrader.js",
  import.meta.url
)

/** Runs the script the way the tool Workflow does. `answer(phase, prompt)` is the agent. */
async function run(lanes, answer) {
  const said = []
  const agent = async (prompt, { phase, schema }) => {
    assert.equal(schema.type, "object")
    said.push({ phase, prompt })
    return answer(phase, prompt)
  }
  // A step that throws ends its lane with null and leaves the others alone.
  const pipeline = (items, ...steps) =>
    Promise.all(
      items.map(async (item, index) => {
        let value = item
        try {
          for (const step of steps) value = await step(value, item, index)
          return value
        } catch {
          return null
        }
      })
    )
  const names = ["args", "agent", "pipeline", "log"]
  const text = readFileSync(FILE, "utf8").replace(/^export /m, "")
  const AsyncFunction = (async () => {}).constructor
  const args = { program: "/x/scripts/progress.mjs", lanes }
  const out = await new AsyncFunction(...names, text)(
    ...[args, agent, pipeline, () => {}]
  )
  return { ...out, said }
}

const LANE = { id: "pull-ktrader-1", kind: "pull request", title: "a task" }
const ready = {
  state: "ready",
  summary: "built",
  pulls: ["u1"],
  owner: ["ask"],
}
const done = { state: "done", summary: "merged", merged: ["u1"], owner: [] }

describe("the workflow that finishes lanes", () => {
  it("has one agent work, another one review, and a third one merge and give the lane back", async () => {
    const finding = { where: "a.ts:1", wrong: "x", example: "y" }
    const { results, failed, said } = await run([LANE], (phase) =>
      phase === "Finish"
        ? ready
        : phase === "Review"
          ? { findings: [finding] }
          : done
    )
    assert.deepEqual(
      said.map(({ phase }) => phase),
      ["Finish", "Review", "Land"]
    )
    assert.match(said[0].prompt, /progress\.mjs take pull-ktrader-1`/)
    assert.match(said[1].prompt, /before they are merged: u1\n/)
    assert.match(said[2].prompt, /a\.ts:1/)
    assert.match(said[2].prompt, /progress\.mjs done pull-ktrader-1 /)
    assert.match(said[2].prompt, /progress\.mjs free pull-ktrader-1 /)
    assert.deepEqual(results, [{ lane: LANE.id, ...done, owner: ["ask"] }])
    assert.deepEqual(failed, [])
  })

  it("leaves a lane alone that somebody else has", async () => {
    const { results, said } = await run([LANE], () => ({
      ...{ state: "not free", summary: "s2 took it", pulls: [], owner: [] },
    }))
    assert.equal(said.length, 1)
    assert.equal(results[0].state, "not free")
  })

  it("lands a lane whose first agent or whose review ended early", async () => {
    const first = await run([LANE], (phase) => (phase === "Land" ? done : null))
    assert.match(first.said.at(-1).prompt, /Finish its work first/)
    assert.match(first.said.at(-1).prompt, /Review the change yourself first/)
    const second = await run([LANE], (phase) =>
      phase === "Finish" ? ready : phase === "Land" ? done : null
    )
    assert.match(second.said.at(-1).prompt, /Review the change yourself first/)
  })

  it("says that nobody reviewed the pull requests of a lane that is stuck", async () => {
    const land = async (state) => {
      const { said } = await run([LANE], (phase) =>
        phase === "Finish" ? { ...ready, state } : done
      )
      assert.deepEqual(
        said.map(({ phase }) => phase),
        ["Finish", "Land"]
      )
      return said[1].prompt
    }
    assert.match(await land("stuck"), /Review the change yourself first/)
    assert.match(await land("nothing to merge"), /What the review found: \[\]/)
  })

  it("goes on with the other lanes when one ends with an error", async () => {
    const other = { ...LANE, id: "s2" }
    const { results, failed } = await run([LANE, other], (phase, prompt) => {
      if (prompt.includes("Your lane: s2")) throw new Error("no usage left")
      return { Finish: ready, Review: { findings: [] }, Land: done }[phase]
    })
    assert.deepEqual(failed, ["s2"])
    assert.equal(results.length, 1)
  })
})
