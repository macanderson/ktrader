import type { JournalPage, Scores } from "@ktrader/live/jobs/readers"
import type { NewsPage } from "@ktrader/live/jobs/news"
import { describe, expectTypeOf, it } from "vitest"

import type { JournalData } from "@/components/views/journal"
import type { LabView } from "@/components/views/lab"
import type { NewsData } from "@/components/views/news"

/**
 * The pages are wired up later. These lines fail the type check the day a
 * reader and the view it is for stop fitting together.
 */
describe("what the readers return", () => {
  it("is exactly what the News page takes", () => {
    expectTypeOf<NewsPage>().toEqualTypeOf<NewsData>()
  })

  it("fits the Journal page as it is", () => {
    expectTypeOf<JournalPage>().toExtend<JournalData>()
  })

  it("fits the Lab page as it is", () => {
    expectTypeOf<Scores["scores"]>().toEqualTypeOf<
      Parameters<typeof LabView>[0]["scores"]
    >()
  })
})
