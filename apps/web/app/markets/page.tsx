import type { Metadata } from "next"

import { Setup } from "@/components/setup"
import { MarketsView } from "@/components/views/markets"

export const metadata: Metadata = { title: "Markets" }

export default function MarketsPage() {
  return <MarketsView setup={<Setup only={["prices"]} />} />
}
