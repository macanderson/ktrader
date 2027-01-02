/**
 * The reports of the library, for agents. `../artifacts/library.ts` does the work, for the page too.
 * The values of a report come from the other tools, called here as whoever makes the report.
 */
import { type ArtifactBlock } from "@ktrader/capabilities/artifact"
import { ARTIFACT_KIND_WORDS } from "@ktrader/capabilities/artifact-kind"
import type { Chart } from "@ktrader/capabilities/chart"
import { chartSummary } from "@ktrader/capabilities/chart-summary"
import {
  CAPABILITIES,
  type CapabilityName,
  type ChangeName,
  isCapabilityName,
  isChange,
  type ReaderName,
} from "@ktrader/capabilities/registry"
import { isSealedTicker, sealedNote } from "@ktrader/live/jobs/seal"
import { originWords } from "@ktrader/reports/words"

import {
  createArtifact,
  deleteArtifact,
  listArtifacts,
  type Maker,
  readArtifact,
  renameArtifact,
  reviseArtifact,
} from "../artifacts/library"
import type { Sources } from "../artifacts/fill"
import { profileOf } from "../profile"

import { detail, plan } from "./change-words"
import {
  type ChangeContext,
  type Changes,
  type Context,
  no,
  type Readers,
  yes,
} from "./handler"
import { at } from "./plain"

type ArtifactReader = Extract<ReaderName, `artifact_${string}`>
export type ArtifactChange = Extract<ChangeName, `artifact_${string}`>

/** Tools that read, and whose answers are words of somebody else or no data of ktrader. */
const NO_SOURCE: ReadonlySet<CapabilityName> = new Set<CapabilityName>([
  "chart_draw",
  "artifact_list",
  "artifact_read",
  "arxiv_search",
  "web_search",
  "web_read",
  "conversation_read",
  "issues_list",
  "issue_read",
])

/** The other tools. Each is called once for a report, however many blocks take values from it. */
function sourcesOf(context: ChangeContext): Sources {
  const asked = new Map<string, ReturnType<Sources["read"]>>()
  const asker = { ...context, conversation: context.conversation ?? null }
  // `invoke.ts` has the table of handlers, which has this file in it.
  const invoke = async (name: string, input: unknown) =>
    (await import("./invoke")).invoke(name, input, asker)
  return {
    read(tool, input) {
      if (!isCapabilityName(tool) || isChange(tool) || NO_SOURCE.has(tool))
        return Promise.resolve(
          no(
            400,
            "no_source",
            `${tool} cannot fill in a report. Name a tool that reads ktrader's own data, such as account_statement or bot_report.`
          )
        )
      const key = JSON.stringify([tool, input])
      const before = asked.get(key)
      if (before) return before
      const now = invoke(tool, input).then((answer) =>
        answer.ok
          ? yes({
              value: answer.value.value,
              title: CAPABILITIES[tool].title,
              readTs: context.tools.now(),
            })
          : answer
      )
      asked.set(key, now)
      return now
    },
    async draw(chart) {
      const answer = await invoke("chart_draw", chart)
      return answer.ok ? yes(answer.value.value as Chart) : answer
    },
  }
}

const shelfOf = ({ tools, viewer }: Context) => ({ store: tools.store, viewer })
const makerOf = (context: ChangeContext): Maker => ({
  ...shelfOf(context),
  now: context.tools.now,
  newId: context.tools.newId,
  sources: sourcesOf(context),
  // A report is not lost over a name.
  account: async () =>
    (await profileOf(context.viewer).catch(() => null))?.name.trim() || null,
  conversation: context.conversation ?? null,
})

/**
 * A table without its rows on sealed markets. A statement is made for the owner, with every line of
 * the account in it, and an agent can read it here.
 */
function unsealed(
  { rowsOf, ...block }: Extract<ArtifactBlock, { type: "table" }>,
  now: number
) {
  const isShut = rowsOf?.markets.map(
    (ticker) => ticker !== null && isSealedTicker(ticker, now, "agent")
  )
  if (!rowsOf || !isShut?.includes(true)) return block
  const isShown = (at: number): boolean => at !== rowsOf.countsOn
  return {
    ...block,
    columns: block.columns.filter((_, at) => isShown(at)),
    rows: block.rows
      .filter((_, row) => !isShut[row])
      .map((row) => row.filter((_, at) => isShown(at))),
    ...sealedNote(),
  }
}

/** A block for a model: a chart as its summary, the rest as the page shows it. */
const plainBlock = (whole: ArtifactBlock, now: number) => {
  const block = whole.type === "table" ? unsealed(whole, now) : whole
  if (block.type === "chart")
    return { id: block.id, type: block.type, chart: chartSummary(block.chart) }
  if (block.type === "figures" || block.type === "table") {
    const { origin, ...rest } = block
    const { asked: _, ...shown } = rest as typeof rest & { asked?: unknown }
    return { ...shown, from: originWords(origin) }
  }
  return block
}

export const artifactReaders: Pick<Readers, ArtifactReader> = {
  async artifact_list(query, context) {
    const { reports, found } = await listArtifacts(query, shelfOf(context))
    return yes({
      reports: reports.map(({ createdTs, updatedTs, versions, ...one }) => ({
        ...one,
        made: at(createdTs),
        changed: at(updatedTs),
        versions: versions.length,
        page: `/library/${one.id}`,
      })),
      moreNotShown: found - reports.length,
    })
  },
  async artifact_read(asked, context) {
    const read = await readArtifact(asked, shelfOf(context))
    if (!read.ok) return read
    const { entry, version, artifact } = read.value
    const { title, kind, period, cover, madeTs, blocks } = artifact
    return yes({
      ...{ id: entry.id, title, kind, period, cover, version },
      made: at(madeTs),
      versions: entry.versions.map((one) => ({
        version: one.version,
        made: at(one.madeTs),
      })),
      conversation: entry.conversation,
      blocks: blocks.map((block) => plainBlock(block, context.tools.now())),
    })
  },
}

/** The report that a change is about, by the name it has. */
async function meant(id: string, context: Context) {
  const read = await readArtifact({ id }, shelfOf(context))
  return read.ok
    ? yes(detail("Report", `${read.value.entry.title} (${id})`))
    : read
}

/** Why it takes its time: what it reads, by the names of the tools. */
const readsOf = (blocks: readonly { type: string }[] | undefined): string => {
  const tools = new Set(
    (blocks ?? []).flatMap((block) =>
      "source" in block
        ? [(block.source as { tool: string }).tool]
        : block.type === "chart"
          ? ["chart_draw"]
          : []
    )
  )
  return tools.size === 0 ? "Nothing" : [...tools].join(", ")
}

export const artifactChanges: Pick<Changes, ArtifactChange> = {
  artifact_create: {
    prepare: ({ title, kind, blocks }) =>
      Promise.resolve(
        plan(
          "Make a report and put it into the library.",
          detail("Report", title),
          detail("Kind", ARTIFACT_KIND_WORDS[kind]),
          detail("Reads", readsOf(blocks))
        )
      ),
    async run(input, context) {
      const made = await createArtifact(input, makerOf(context))
      if (!made.ok) return made
      context.onReport?.(made.value)
      return yes(
        `Made the report "${made.value.title}". Its id is ${made.value.id}, and it is at /library/${made.value.id}.`
      )
    },
  },

  artifact_revise: {
    async prepare({ id, title, blocks }, context) {
      const report = await meant(id, context)
      return report.ok
        ? plan(
            "Make a new version of a report. The older ones stay.",
            report.value,
            ...(title === undefined ? [] : [detail("New name", title)]),
            detail("Reads", readsOf(blocks))
          )
        : report
    },
    async run(input, context) {
      const made = await reviseArtifact(input, makerOf(context))
      if (!made.ok) return made
      context.onReport?.(made.value)
      return yes(
        `Made version ${made.value.version} of the report "${made.value.title}". It is at /library/${made.value.id}.`
      )
    },
  },

  artifact_rename: {
    async prepare({ id, title }, context) {
      const report = await meant(id, context)
      return report.ok
        ? plan(
            "Give a report another name.",
            report.value,
            detail("New name", title)
          )
        : report
    },
    run: (input, context) => renameArtifact(input, shelfOf(context)),
  },

  artifact_delete: {
    async prepare({ id }, context) {
      const report = await meant(id, context)
      return report.ok
        ? plan(
            "Delete a report with all of its versions, for good.",
            report.value
          )
        : report
    },
    run: (input, context) => deleteArtifact(input, shelfOf(context)),
  },
}
