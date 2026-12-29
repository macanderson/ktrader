import type * as React from "react"

/*
 * The brand's icons, from docs/brand/icons. Strokes are 2 px with square corners,
 * and the solid slab is the arm of the k.
 */
export type Icon = React.ComponentType<React.SVGProps<SVGSVGElement>>

function Frame({ children, ...props }: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeMiterlimit={10}
      {...props}
    >
      {children}
    </svg>
  )
}

export function NowIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <circle cx="12" cy="12" r="9" />
      <path fill="currentColor" stroke="none" d="M7.6 16L14 8h2.8L10.4 16Z" />
    </Frame>
  )
}

export function LevelsIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <path d="M3 5h18M3 19h18M3 12h3.5M17.5 12H21" />
      <path fill="currentColor" stroke="none" d="M7.9 15L12.7 9h3.4L11.3 15Z" />
    </Frame>
  )
}

export function FlowIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <path d="M3 8h15M14 3.5 18.5 8 14 12.5" />
      <path d="M21 17H6M10 12.5 5.5 17 10 21.5" />
    </Frame>
  )
}

export function MarketsIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <path d="M3 4h18v16H3zM3 9.5h18M9 9.5V20" />
      <path
        fill="currentColor"
        stroke="none"
        d="M12.2 17.5L16.2 12.5h2.8L15 17.5Z"
      />
    </Frame>
  )
}

export function BacktestIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <path d="M3 4v5h5" />
      <path d="M3.6 9A9 9 0 1 1 3 12.5" />
      <path d="M12 7v5.5l4 2.5" />
    </Frame>
  )
}

export function BotIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <path d="M4 8h16v12H4zM12 8V3M9 3h6M1.5 12v4M22.5 12v4" />
      <path
        fill="currentColor"
        stroke="none"
        d="M7.2 16.5L10.8 12h1.7L8.9 16.5Z"
      />
      <path
        fill="currentColor"
        stroke="none"
        d="M12.7 16.5L16.3 12h1.7L14.4 16.5Z"
      />
    </Frame>
  )
}

export function NewsIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <path d="M4 3h16v18H4zM8 13h8M8 17h5" />
      <path fill="currentColor" stroke="none" d="M8 6h8v4H8z" />
    </Frame>
  )
}

export function StrategiesIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <path d="M4 19h16M4 12h16M4 5h16" />
      <path
        fill="currentColor"
        stroke="none"
        d="M7 2.5h4v5H7zM13 9.5h4v5h-4zM8 16.5h4v5H8z"
      />
    </Frame>
  )
}

export function JournalIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <path d="M5 3h14v18H5zM9 3v18" />
      <path d="M12.5 8H16M12.5 12H16" />
    </Frame>
  )
}

export function LabIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <path d="M8 3h8M10 3v6L4 21h16L14 9V3" />
      <path fill="currentColor" stroke="none" d="M9.2 13.5h5.6l2.5 5.5H6.7z" />
    </Frame>
  )
}
