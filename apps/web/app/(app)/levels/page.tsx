import type { Metadata } from "next"

import { PlaybookCard } from "@/components/playbook-card"
import { Setup } from "@/components/setup"
import { LevelsView } from "@/components/views/levels"

export const metadata: Metadata = { title: "Levels" }

export default function LevelsPage() {
  return (
    <LevelsView
      setup={
        <>
          <Setup only={["prices"]} />
          <PlaybookCard kind="hours" />
        </>
      }
    />
  )
}
