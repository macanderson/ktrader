import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { Suspense } from "react"

import { SAMPLE_NAMES } from "@/app/kit/sample-names"
import { SampleView } from "@/app/kit/sample-view"

export const metadata: Metadata = { title: "Sample page" }

export const generateStaticParams = () => SAMPLE_NAMES.map((view) => ({ view }))

export default function SamplePage({ params }: PageProps<"/kit/[view]">) {
  return (
    <Suspense>
      <Sample params={params} />
    </Suspense>
  )
}

async function Sample({ params }: Pick<PageProps<"/kit/[view]">, "params">) {
  const { view } = await params
  const name = SAMPLE_NAMES.find((known) => known === view)
  if (!name) notFound()
  return <SampleView name={name} />
}
