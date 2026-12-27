import { normCdf } from "@ktrader/core"
import { KALSHI_WS_URL } from "@ktrader/kalshi"
import { Badge } from "@ktrader/ui/components/badge"

// Placeholder shell: proves that the workspace packages, the design system and
// the build pipeline are wired together. The dashboard replaces this page.
export default function Page() {
  const oneSigma = normCdf(1)
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="flex max-w-md flex-col gap-3">
        <Badge variant="outline" className="w-fit font-mono">
          ktrader
        </Badge>
        <h1 className="text-2xl font-medium tracking-tight">
          Signal terminal for Kalshi Bitcoin contracts
        </h1>
        <p className="text-sm text-muted-foreground">
          The engine is wired up: P(Z ≤ 1) ={" "}
          <span className="font-mono tabular-nums">{oneSigma.toFixed(6)}</span>.
          Live data will stream from{" "}
          <span className="font-mono text-xs break-all">{KALSHI_WS_URL}</span>.
        </p>
      </div>
    </main>
  )
}
