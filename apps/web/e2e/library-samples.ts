/**
 * A library of made-up reports, kept by a browser test in place of the server's storage. What a
 * page gets is made by the same code as on the server (`server/artifacts/answers.ts`).
 */
import type { Artifact } from "@ktrader/capabilities/artifact"
import { memoryStore, type Viewer } from "@ktrader/db"
import { SAMPLE_MADE, SAMPLE_REPORTS } from "@ktrader/reports/samples"
import type { Page } from "@playwright/test"

import { LIBRARY_URL, type LibraryChange } from "../app/library/api"
import {
  changeLibrary,
  libraryShown,
  paperShown,
  reportPdf,
  reportPicture,
  reportShown,
} from "../server/artifacts/answers"
import { beginningOf } from "../server/artifacts/fill"
import { saveVersion, type Shelf } from "../server/artifacts/store"
import type { Answer } from "../server/http"

const VIEWER: Viewer = { userId: "owner", role: "owner" }
/** The conversation that the long report came from. */
export const TALK = "talk-of-the-report"

export interface FakeLibrary {
  shelf: Shelf
  /** The addresses that were asked, without the host. */
  asked: string[]
}

const put = (shelf: Shelf, id: string, number: number, artifact: Artifact) =>
  saveVersion(shelf, {
    ...{ id, artifact, begins: beginningOf(artifact.blocks) },
    after: number === 1 ? null : number - 1,
    conversation: id === "long" ? TALK : null,
  })

/** The reports `short`, `long` with two versions, and `wide`. `isEmpty`: none at all. */
export async function fakeLibrary(
  page: Page,
  { isEmpty = false } = {}
): Promise<FakeLibrary> {
  const shelf: Shelf = { store: memoryStore(), viewer: VIEWER }
  const asked: string[] = []
  const { short, long, wide } = SAMPLE_REPORTS
  const before = { ...long, madeTs: SAMPLE_MADE - 86_400_000 }
  if (!isEmpty)
    for (const [id, number, artifact] of [
      ["wide", 1, { ...wide, madeTs: SAMPLE_MADE - 40 * 86_400_000 }],
      ["long", 1, { ...before, blocks: long.blocks.slice(0, 4) }],
      ["long", 2, long],
      ["short", 1, { ...short, madeTs: SAMPLE_MADE - 3_600_000 }],
    ] as const)
      await put(shelf, id, number, artifact)

  await page.route(`**${LIBRARY_URL}**`, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    asked.push(`${request.method()} ${url.pathname}${url.search}`)
    const [id = "", form] = url.pathname
      .slice(LIBRARY_URL.length + 1)
      .split("/")
    const answerOf = (): Promise<Response | Answer<unknown>> => {
      if (request.method() === "POST")
        return changeLibrary(request.postDataJSON() as LibraryChange, shelf)
      if (id === "") return libraryShown(url.searchParams, shelf, SAMPLE_MADE)
      const answers = {
        paper: paperShown,
        pdf: reportPdf,
        picture: reportPicture,
      }
      const answer =
        form !== undefined && form in answers
          ? answers[form as keyof typeof answers]
          : reportShown
      return answer(id, url.searchParams, shelf)
    }
    const answer = await answerOf()
    if (answer instanceof Response)
      return route.fulfill({
        headers: Object.fromEntries(answer.headers),
        body: Buffer.from(await answer.arrayBuffer()),
      })
    return route.fulfill(
      answer.ok
        ? { json: answer.value }
        : { status: answer.status, json: answer.refusal }
    )
  })
  return { shelf, asked }
}
