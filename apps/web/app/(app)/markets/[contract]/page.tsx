import { SERIES_FACTS, type SeriesFacts } from "@ktrader/kalshi/contract-kinds"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { connection } from "next/server"
import { Suspense } from "react"

import { SampleNote } from "@/app/journal/sample-note"
import {
  contractId,
  contractName,
  contractWith,
  hasLiveOdds,
} from "@/app/trading/contracts"
import { ContractLive } from "@/components/contract/live"
import { ContractSwitch } from "@/components/contract/switch"
import { NoAnswer } from "@/components/no-answer"
import { Setup } from "@/components/setup"
import { ContractSkeleton, ContractView } from "@/components/views/contract"
import { pageReading } from "@/server/pages/ask"

type Props = PageProps<"/markets/[contract]">

/** Every contract type of the list. One that only a bot's old trades know is made when it is asked for. */
export const generateStaticParams = () =>
  SERIES_FACTS.map((facts) => ({ contract: contractId(facts) }))

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const facts = contractWith((await params).contract)
  return { title: facts ? contractName(facts) : "Not found" }
}

export default function ContractPage({ params }: Props) {
  return (
    <Suspense fallback={<ContractSkeleton />}>
      <Contract params={params} />
    </Suspense>
  )
}

async function Contract({ params }: Pick<Props, "params">) {
  const facts = contractWith((await params).contract)
  if (!facts) notFound()
  const live = (
    <ContractLive
      facts={facts}
      setup={hasLiveOdds(facts) && <Setup only={["prices"]} />}
    />
  )
  return (
    <>
      <header className="mb-4">
        <p className="mb-1 eyebrow text-muted-foreground">{facts.class.name}</p>
        <h1 className="sr-only">{contractName(facts)}</h1>
        <ContractSwitch facts={facts} />
      </header>
      {/* Only the header does not wait: the prices stand among what the bots did there. */}
      <Suspense
        fallback={
          <div className="grid gap-8">
            <ContractSkeleton />
          </div>
        }
      >
        <WithBots facts={facts} live={live} />
      </Suspense>
    </>
  )
}

/** Read when the page is asked for. The page then keeps itself up to date. */
async function WithBots({
  facts,
  live,
}: {
  facts: SeriesFacts
  live: React.ReactNode
}) {
  await connection()
  const read = await pageReading("contract", contractId(facts))
  // The prices come from somewhere else, so they stay.
  if (!read.ok)
    return (
      <>
        {live}
        <NoAnswer why={read.why} />
      </>
    )
  if (!read.value) return live
  const { sample, found } = read.value
  // Nobody has a contract type that is in no list and that no bot traded.
  if (!found) notFound()
  return (
    <>
      <SampleNote sample={sample} />
      <ContractView facts={facts} live={live} first={found} />
    </>
  )
}
