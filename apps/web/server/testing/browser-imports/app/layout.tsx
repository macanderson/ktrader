import type { ReactNode } from "react"

/** An app that must not build. `server/browser-imports.test.ts` builds it and reads why. */
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
