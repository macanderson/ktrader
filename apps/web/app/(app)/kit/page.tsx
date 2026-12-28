import type { Metadata } from "next"

import { Gallery } from "@/app/kit/gallery"

export const metadata: Metadata = { title: "Component gallery" }

export default function KitPage() {
  return <Gallery />
}
