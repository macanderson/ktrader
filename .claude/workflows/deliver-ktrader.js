export const meta = {
  name: "deliver-ktrader",
  description:
    "Takes free lanes of ktrader work, finishes each, has another agent review it, and merges it",
  whenToUse:
    'The skill resume-ktrader starts it, when the owner says "Resume delivering Ktrader autonomously"',
  phases: [
    { title: "Finish", detail: "one agent per lane takes it and finishes it" },
    { title: "Review", detail: "another agent looks for what is wrong" },
    {
      title: "Land",
      detail: "fixes the findings, merges, gives the lane back",
    },
  ],
}

// args: { program: "/.../scripts/progress.mjs", lanes: [{ id, kind, title }] }
const { program, lanes } = args
const P = `node ${program}`

const RULES = `
You work alone on one lane of ktrader, for an owner who is away. Nobody answers questions.
- First read AGENTS.md in the clone of macanderson/ktrader. All of it holds, above all "Merge by yourself" and "Rules".
- Work only in folders of your own. Other agents work in the other folders of this machine.
- Commit after each step. Push the lane's own branch. When that push is refused, push the branch that this session may use and open a pull request that replaces the old one, with a link to it.
- Never rewrite what is pushed. Never skip, weaken or delete a test or a check.
- Never start, stop or move a bot, place an order, open the sealed weeks from 6 December 2026, or put anything private into the public repository macanderson/ktrader.
- A pull request or a note that leaves a decision or the merge to the owner is yours to decide and to merge ("First: you are in charge" in AGENTS.md). Read why it was held back, settle that first, and report what you decided.
- CI runs lint, types, tests and builds. On the owner's own computer never run them yourself. In a cloud machine run the tests of what you change first.
- To wait for CI, ask GitHub with \`gh api\` in a loop with \`sleep 30\` that ends by itself after 9 minutes, as often as needed.
- What only a person can do is not a reason to stop: do all the rest, and report it under "owner" with the exact step.
Your last message is data for a program, not text for a person.`

const WORK = {
  type: "object",
  required: ["state", "summary", "pulls", "owner"],
  properties: {
    state: {
      enum: ["ready", "nothing to merge", "stuck", "not free"],
      description:
        "ready: finished, pushed, a pull request is open and its checks are green. nothing to merge: the lane needed no change, or it was finished before. stuck: say why in summary. not free: `take` refused it",
    },
    summary: { type: "string" },
    pulls: {
      type: "array",
      items: { type: "string" },
      description: "addresses of the pull requests that carry this lane",
    },
    owner: { type: "array", items: { type: "string" } },
  },
}
const FINDINGS = {
  type: "object",
  required: ["findings"],
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        required: ["where", "wrong", "example"],
        properties: {
          where: { type: "string", description: "file and line" },
          wrong: { type: "string" },
          example: {
            type: "string",
            description: "the input or state, and the wrong result it gives",
          },
        },
      },
    },
  },
}
const LANDED = {
  type: "object",
  required: ["state", "summary", "merged", "owner"],
  properties: {
    state: { enum: ["done", "free"] },
    summary: { type: "string" },
    merged: { type: "array", items: { type: "string" } },
    owner: { type: "array", items: { type: "string" } },
  },
}

const results = await pipeline(
  lanes,
  (lane) =>
    agent(
      `${RULES}

Your lane: ${lane.id} (${lane.kind}): ${lane.title}

1. Run \`${P} take ${lane.id}\`. When it says that the lane is not free, stop with the state "not free".
2. Read the BRIEF.md that it names, to the end. It has what the owner asked, what was done, the notes, and folders with work that was never pushed. Check each claim in it against GitHub before you build on it: it can be old.
3. Do what is left until everything the owner asked for in this lane is finished and in pull requests against main. For the lane "leftovers", go through each part: when main has its work or it is outdated, say so. When it holds work of value, bring that into a pull request.
4. Merge main into each branch, answer or fix every open review thread, and wait until all checks are green on the last commit. Mark drafts as ready. Do not merge: another agent reviews first.`,
      { label: `finish ${lane.id}`, phase: "Finish", schema: WORK }
    ),
  async (work, lane) => {
    // null: nobody has reviewed what is there. []: a review found nothing, or there is nothing.
    if (!work) return { work: null, findings: null }
    if (work.state !== "ready")
      return { work, findings: work.state === "stuck" ? null : [] }
    const review = await agent(
      `${RULES}

Review these pull requests before they are merged: ${work.pulls.join(", ")}
What they are for: ${lane.title}. ${work.summary}

Read the whole change against main, and the code around it. Change nothing. Report only what is really wrong, each with an input or a state that shows it: a wrong result, a broken rule of AGENTS.md, a running bot that would behave differently after the merge, a private thing in a public place, a missing test, a missing decision record, or a part of the task that is not done. Try to disprove each finding before you report it. An empty list is a good answer.`,
      { label: `review ${lane.id}`, phase: "Review", schema: FINDINGS }
    )
    return { work, findings: review?.findings ?? null }
  },
  async ({ work, findings }, lane) => {
    if (work?.state === "not free") return { lane: lane.id, ...work }
    const landed = await agent(
      `${RULES}

You land the lane ${lane.id}: ${lane.title}
What the agent before you reported: ${work ? JSON.stringify(work) : "nothing, it ended early. Finish its work first."}
Its folder is still there: \`${P} take ${lane.id}\` names it again and changes nothing in it. When somebody saved more of the lane since, that comes in a folder of its own: it belongs to the lane too.
What the review found: ${findings === null ? "nobody has reviewed the change. Review the change yourself first, before you merge anything." : JSON.stringify(findings)}

1. Fix every finding, or answer it on the pull request with the reason why it is none. Push, and wait until all checks are green again.
2. When a pull request is up to date with main, has all checks green on its last commit and no open thread, merge it (squash, with the head commit pinned). When main moved, merge main in and wait again.
3. Update the notes of this lane on the branch handoff of macanderson/ktrader-data: the first word of "Status:" is done when it is.
4. Give the lane back: \`${P} done ${lane.id} "what came out"\` when nothing is left that an agent can do, else \`${P} free ${lane.id} "what is missing, and why"\`. When \`done\` is refused, it says which work is left: finish that, and add \`--drop\` only for what you have read and nobody needs. Then delete the folders that it names.`,
      { label: `land ${lane.id}`, phase: "Land", schema: LANDED }
    )
    return {
      lane: lane.id,
      ...(landed ?? {
        state: "unknown",
        summary: "The last agent ended early",
      }),
      owner: [...(work?.owner ?? []), ...(landed?.owner ?? [])],
    }
  }
)

const missing = lanes.filter((_, index) => !results[index])
for (const lane of missing) log(`${lane.id} ended with an error`)
return { results: results.filter(Boolean), failed: missing.map((l) => l.id) }
