import type { Metadata } from "next"

import { PressLink } from "./press"

export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
}

/**
 * Where the link of a mail leads. Opening it uses nothing up: mail programs open links to check them. Only the
 * button does, and what is secret stands behind `#`, which the server never gets with the page.
 */
export default function SignInLinkPage() {
  return <PressLink />
}
