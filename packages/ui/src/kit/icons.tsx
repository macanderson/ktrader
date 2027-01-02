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

export function HomeIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <path d="M2.500 11.500 12 3.500l9.500 8M5 10v11h14V10" />
      <path
        fill="currentColor"
        stroke="none"
        d="M8.6 18.5L13.4 12.5h2.6L11.2 18.5Z"
      />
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

/** A statement: a sheet with three bars of a chart on it. */
export function ReportsIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <path d="M5 3h14v18H5zM8.500 7H13" />
      <path
        fill="currentColor"
        stroke="none"
        d="M8 14h2v4H8zM11 11h2v7h-2zM14 13h2v5h-2z"
      />
    </Frame>
  )
}

/** The library of reports: two sheets one behind the other, and the slab of the k. */
export function LibraryIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <path d="M8 7h12v14H8zM5 17H4V3h12v1" />
      <path
        fill="currentColor"
        stroke="none"
        d="M10.800 17.500L15.600 11h2.600L13.400 17.500Z"
      />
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

/** A shepherd's crook. */
export function ShepherdIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <path d="M8 22V3h10v8h-5V7.500" />
      <path
        fill="currentColor"
        stroke="none"
        d="M12.200 20.500L16.200 15.500h2.800L15 20.500Z"
      />
    </Frame>
  )
}

/** A page of notes under a lens. */
export function ResearchIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <Frame {...props}>
      <path d="M12 21H4V3h13v5M7.500 7.500H13M7.500 11.500H10" />
      <path d="M15.500 19a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM18.500 18l3 3" />
    </Frame>
  )
}
