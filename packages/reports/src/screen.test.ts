import type { Artifact } from "@ktrader/capabilities/artifact"
import { describe, expect, it } from "vitest"

import { SANDBOX } from "./sandbox"
import { paperOf } from "./paper/document"
import { previewHtml } from "./paper/preview"
import { SAMPLE_REPORTS } from "./samples"
import { screenHtml } from "./screen"

const BAD = `</script></style><script>parent.stolen=1</script><img src=x onerror="alert(1)">`

/** Every place that words of an agent, or of what it read, can come from. */
const hostile: Artifact = {
  ...SAMPLE_REPORTS.short,
  ...{ title: BAD, period: BAD, account: BAD },
  blocks: [
    { id: "b1", type: "heading", text: BAD, level: 1 },
    { id: "b2", type: "text", text: `**${BAD}**\n\n- ${BAD}` },
    { id: "b3", type: "note", text: BAD, tone: "caution" },
    {
      ...{ id: "b4", type: "figures", title: BAD },
      items: [{ label: BAD, value: BAD }],
      origin: { source: BAD, readTs: 0 },
    },
    {
      ...{ id: "b5", type: "table", title: BAD, left: 0 },
      columns: [{ label: BAD, isNumber: false }],
      rows: [[BAD]],
      origin: { source: BAD, readTs: 0 },
    },
    ...SAMPLE_REPORTS.short.blocks.flatMap((block) =>
      block.type === "chart"
        ? [{ ...block, chart: { ...block.chart, title: BAD, note: BAD } }]
        : []
    ),
  ],
}

describe("a report in its frame", () => {
  it("never shares an origin with the app", () => {
    expect(SANDBOX.split(" ")).not.toContain("allow-same-origin")
    expect(SANDBOX).not.toMatch(/top-navigation|popups|forms|modals/)
  })

  it("may ask for nothing, and runs one script alone, by its hash", () => {
    for (const html of [
      screenHtml(SAMPLE_REPORTS.long),
      previewHtml(paperOf(SAMPLE_REPORTS.long)),
    ]) {
      const policy = /Content-Security-Policy" content="([^"]*)"/
        .exec(html)?.[1]
        ?.replaceAll("&#39;", "'")
      expect(policy).toContain("default-src 'none'")
      expect(policy).toMatch(/script-src ('none'|'sha256-[\w+/=]+');/)
      expect(policy).not.toMatch(/https?:|script-src[^;]*unsafe/)
    }
  })

  it("lets no word of a report become markup", () => {
    for (const html of [
      screenHtml(hostile),
      screenHtml(hostile, "dark"),
      previewHtml(paperOf(hostile, { cover: true })),
    ]) {
      expect(html).not.toContain("<script>parent")
      expect(html).not.toContain("<img")
      expect(html.match(/<\/style>/g)).toHaveLength(1)
    }
  })

  it("shows the same words on a screen as on paper", () => {
    const html = screenHtml(SAMPLE_REPORTS.long)
    for (const said of [
      "The month in numbers",
      "+$28.74",
      "Dec 17, 2026",
      "<strong>made up</strong>",
      "Worked out or written by the agent",
      "Read Dec 31, 2026, 3:14 PM New York time.",
    ])
      expect(html).toContain(said)
    expect(html.match(/<figure/g)).toHaveLength(4)
  })
})
