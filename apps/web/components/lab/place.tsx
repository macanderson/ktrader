"use client"

import { usePathname, useSearchParams } from "next/navigation"
import { Suspense } from "react"

import { isPractice } from "@/lib/lab/experiments/address"
import { LabHeader } from "@/components/lab/header"
import { type LabTab, labTabAt } from "@/lib/lab/address"

/** The header of the Lab for the page that is open. */
export function LabPlace() {
  const tab = labTabAt(usePathname())
  return (
    // The build knows the path of a page, and not what the address asks for.
    <Suspense fallback={<LabHeader tab={tab} />}>
      <AskedHeader tab={tab} />
    </Suspense>
  )
}

function AskedHeader({ tab }: { tab: LabTab }) {
  const practice = useSearchParams().get("practice") ?? undefined
  return <LabHeader tab={tab} isPractice={isPractice({ practice })} />
}
