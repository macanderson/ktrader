import type * as React from "react"

/**
 * Stands in for `kit/explain` in unit tests and draws what the icon opens in its place: static
 * markup has no popovers and no windows, so a moved text could not be checked otherwise.
 *
 *     vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))
 */
export const Explain = ({
  about,
  children,
}: {
  about: string
  children: React.ReactNode
}) => <div data-explain={about}>{children}</div>
