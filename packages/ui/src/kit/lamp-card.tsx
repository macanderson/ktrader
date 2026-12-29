import { cva } from "class-variance-authority"

import { CroppedMark } from "@ktrader/ui/kit/brand"
import { Countdown, WindowBar } from "@ktrader/ui/kit/countdown"
import { DIRECTION_TEXT, HeavyArrow } from "@ktrader/ui/kit/direction"
import { cn } from "@ktrader/ui/lib/utils"

/** `up` and `down` light the card. Everything else stays dark. */
export type Tone = "up" | "down" | "wait"

/** The card sets four colours once; everything inside it uses those four. */
const lamp = cva(
  "@container/lamp relative isolate grid gap-[clamp(1.25rem,5cqi,1.75rem)] overflow-hidden rounded-xl p-5 @md/call:p-7",
  {
    variants: {
      tone: {
        up: "bg-(--lamp-fill) text-(--lamp-ink) [--lamp-art:var(--up-art)] [--lamp-fill:var(--up-solid)] [--lamp-ink:var(--up-ink)] [--lamp-soft:var(--up-ink-soft)]",
        down: "bg-(--lamp-fill) text-(--lamp-ink) [--lamp-art:var(--down-art)] [--lamp-fill:var(--down-solid)] [--lamp-ink:var(--down-ink)] [--lamp-soft:var(--down-ink-soft)]",
        wait: "border bg-(--lamp-fill) text-(--lamp-ink) [--lamp-art:var(--muted)] [--lamp-fill:var(--wait-solid)] [--lamp-ink:var(--wait-ink)] [--lamp-soft:var(--wait-ink-soft)]",
      },
    },
  }
)

const word = cva(
  "flex items-baseline gap-[0.1em] leading-none font-extrabold font-stretch-normal",
  {
    variants: {
      size: {
        /** Three letters or fewer fill the card at this size. */
        short: "text-[clamp(5.5rem,29cqi,8.5rem)] tracking-[-0.045em]",
        long: "text-[clamp(3.25rem,20.5cqi,7.25rem)] tracking-[-0.045em]",
        quiet: "text-[clamp(3rem,15cqi,5rem)] tracking-[-0.02em]",
      },
      shade: {
        ink: "",
        soft: "text-(--lamp-soft)",
        up: DIRECTION_TEXT.up,
        down: DIRECTION_TEXT.down,
      },
    },
  }
)

/** The frame of the hero card: which contract, how long is left, and one big word. */
export function LampCard({
  tone,
  kind,
  name,
  from,
  until,
  countTo,
  countLabel,
  now,
  lead,
  answer,
  lean,
  proven = true,
  reason,
  children,
}: {
  tone: Tone
  /** The kind of contract, and which one. */
  kind: string
  name: string
  from: number
  until: number
  /** What the clock counts down to. The end, unless the contract has not opened. */
  countTo?: number
  countLabel: string
  now: number | null
  /** A few words above the big one, to say what it stands for. */
  lead?: string
  answer: string
  /** The side ktrader leans to while the card waits. It colours the word, never the card. */
  lean?: "up" | "down" | null
  /** Whether results back that side. The word has no colour until they do. */
  proven?: boolean
  reason?: React.ReactNode
  /** Figures at the foot of the card. */
  children?: React.ReactNode
}) {
  const arrow = tone === "wait" ? lean : tone
  const shade = tone === "wait" ? ((proven && lean) || "soft") : "ink"
  const size = tone === "wait" ? "quiet" : answer.length <= 3 ? "short" : "long"
  return (
    <div className={lamp({ tone })}>
      <CroppedMark className="-top-[34%] -right-[22%] h-[168%] text-(--lamp-art)" />
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="eyebrow text-sm">{kind}</p>
          <p className="mt-1 text-sm text-(--lamp-soft) @md/call:text-base">
            {name}
          </p>
        </div>
        <div className="text-right">
          <Countdown
            until={countTo ?? until}
            now={now}
            className="block text-[clamp(2rem,9.4cqi,3rem)] leading-none display trim-caps"
          />
          <p className="mt-2 eyebrow text-(--lamp-soft)">{countLabel}</p>
        </div>
      </header>

      <div className="grid gap-4">
        {lead && <p className="eyebrow text-sm text-(--lamp-soft)">{lead}</p>}
        <p className={word({ size, shade })}>
          {arrow && (
            <HeavyArrow
              direction={arrow}
              className="-ml-[0.03em] h-[0.727em]"
            />
          )}
          <span className="trim-caps">{answer}</span>
        </p>
        {reason}
      </div>

      <WindowBar
        from={from}
        until={until}
        now={now}
        className={cn(tone === "wait" && "text-(--lamp-soft)")}
      />
      {children}
    </div>
  )
}
