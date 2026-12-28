import type { Metadata } from "next"

import { Setup } from "@/components/setup"
import { FlowView } from "@/components/views/flow"

export const metadata: Metadata = { title: "Flow" }

export default function FlowPage() {
  return <FlowView setup={<Setup only={["prices"]} />} />
}
