"use client"

import { environmentVault } from "@ktrader/db/viewer"

export default function Page() {
  return <p>{typeof environmentVault}</p>
}
