"use client"

import { environmentVault } from "@ktrader/db"

export default function Page() {
  return <p>{typeof environmentVault}</p>
}
