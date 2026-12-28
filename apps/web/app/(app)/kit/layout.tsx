import type { Metadata } from "next"
import { notFound } from "next/navigation"

export const metadata: Metadata = {
  robots: { index: false, follow: false },
}

/** For building and checking the interface. Nothing under /kit exists on the production site. */
export default function KitLayout({ children }: LayoutProps<"/kit">) {
  if (process.env.VERCEL_ENV === "production") notFound()
  return (
    <>
      <p className="mb-6 rounded-xl bg-warn-wash px-4 py-3 md:w-fit">
        <strong className="font-semibold">
          Everything here is a made-up sample.
        </strong>{" "}
        No number on this page came from a market.
      </p>
      {children}
    </>
  )
}
