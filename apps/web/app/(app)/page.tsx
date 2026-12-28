import { PlaybookCard } from "@/components/playbook-card"
import { Setup } from "@/components/setup"
import { NowView } from "@/components/views/now"

export default function NowPage() {
  return (
    <NowView
      setup={
        <>
          <Setup only={["prices"]} />
          <PlaybookCard />
        </>
      }
    />
  )
}
