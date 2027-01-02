import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { requireViewerPage } from "@/app/owner"
import { ReportSkeleton, ReportView } from "@/components/library/report"

type Props = PageProps<"/library/[id]">

/** The build needs an address to make the frame of the page from. No report has this one. */
export const generateStaticParams = () => [{ id: "a-report" }]

/** Without the name of the report: whoever passes the address on shows nothing with it. */
export const metadata: Metadata = { title: "Report" }

export default function ReportPage({ params }: Props) {
  return (
    <Suspense fallback={<ReportSkeleton />}>
      <Report params={params} />
    </Suspense>
  )
}

async function Report({ params }: Pick<Props, "params">) {
  await connection()
  await requireViewerPage("signed_in")
  const { id } = await params
  return <ReportView key={id} id={id} />
}
