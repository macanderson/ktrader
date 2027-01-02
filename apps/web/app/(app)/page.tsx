import { redirect } from "next/navigation"
import { connection } from "next/server"
import { Suspense } from "react"

import { SampleNote } from "@/app/journal/sample-note"
import { NoAnswer } from "@/components/no-answer"
import { HomeSkeleton, HomeView } from "@/components/views/home"
import { Welcome } from "@/components/views/welcome"
import { pageReading } from "@/server/pages/ask"

/** The dashboard: both accounts, and every market that the bots trade. */
export default function HomePage() {
  return (
    <Suspense fallback={<HomeSkeleton />}>
      <Home />
    </Suspense>
  )
}

/** Read when the page is asked for. The page then keeps itself up to date. */
async function Home() {
  await connection()
  const who = await pageReading("account", null)
  // Nothing of theirs is there yet, and the numbers of this page would all be empty.
  if (who.ok && who.value.isSuperUser === false)
    return <Welcome name={who.value.name} />
  const read = await pageReading("trading", null)
  if (!read.ok)
    return (
      <>
        <h1 className="sr-only">Home</h1>
        <NoAnswer why={read.why} />
      </>
    )
  // Somebody that strategies are shared with has one page, and this is the way to it.
  if (!read.value) redirect("/shared")
  return (
    <>
      <SampleNote sample={read.value.sample} />
      <HomeView first={read.value.trading} />
    </>
  )
}
