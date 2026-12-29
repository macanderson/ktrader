"use client"

import { unpackBars } from "@ktrader/db/bars"

/** The one part of the package that a browser may load. */
export default function Page() {
  return <p>{typeof unpackBars}</p>
}
