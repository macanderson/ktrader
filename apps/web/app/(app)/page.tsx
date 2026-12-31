import { can } from "@ktrader/db"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import { connection } from "next/server"
import { Suspense } from "react"

import { botTools } from "@/app/api/bot/tools"
import { SampleNote } from "@/app/journal/sample-note"
import { readTrading } from "@/app/trading/load"
import { MoreLink } from "@/components/more-link"
import { HomeSkeleton, HomeView } from "@/components/views/home"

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
  const [paper, real] = [await botTools("paper"), await botTools("real")]
  if (!can(paper.viewer, "practice_bot"))
    return (
      <>
        <h1 className="sr-only">Home</h1>
        <EmptyState
          size="page"
          icon={<LockIcon />}
          title="Bots are not part of this account"
          description="What your bots trade and make shows up here once they are."
        />
        <p className="mt-4">
          <MoreLink href="/markets">See the markets</MoreLink>
        </p>
      </>
    )
  return (
    <>
      <SampleNote sample={paper.sample} />
      <HomeView first={await readTrading({ paper, real })} />
    </>
  )
}
