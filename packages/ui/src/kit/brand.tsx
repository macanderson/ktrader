import * as React from "react"

import { cn } from "@ktrader/ui/lib/utils"

/*
 * The logo and what is cut from it. The shapes come from docs/brand/source/brand.py.
 * This is the only place where mint does not mean money.
 */
const STEM = "M0 0L18 0L18 88L0 88Z"
const ARM = "M26 54L50.4 23.5L72 23.5L39.17 64.54Z"
const LEG = "M41.4 71.4L52 58.1L72 88L51.4 88Z"
const TRADER =
  "M105.34 88C99.88 88 95.78 86.61 93.03 83.82C90.27 81.03 88.9 76.93 88.9 71.53L88.9 37.68L76.6 37.68L76.6 23.5L88.9 23.5L88.9 6.73L107.33 3.16L107.33 23.5L123.6 23.5L123.6 37.68L107.33 37.68L107.33 66.28C107.33 68.4 107.83 69.89 108.83 70.74C109.83 71.59 111.29 72.01 113.21 72.01L123.6 72.01L123.6 88ZM129.15 88L129.15 23.5L146.13 23.5L146.84 34.03L147.55 34.03C148.92 30.52 151.15 27.73 154.25 25.67C157.35 23.6 161.06 22.57 165.36 22.57C166.47 22.57 167.49 22.6 168.41 22.66C169.32 22.72 170.15 22.82 170.86 22.95L170.86 39.87C169.98 39.65 169.03 39.5 167.99 39.4C166.96 39.31 165.94 39.26 164.94 39.26C161.53 39.26 158.57 39.85 156.06 41.04C153.55 42.23 151.6 44.08 150.18 46.58C148.77 49.09 148 52.32 147.85 56.29L147.85 88ZM201.4 89.16C196.66 89.16 192.33 88.39 188.44 86.83C184.54 85.27 181.18 83.03 178.38 80.09C175.57 77.16 173.41 73.65 171.89 69.56C170.38 65.47 169.62 60.89 169.62 55.8C169.62 48.95 170.95 43.03 173.61 38.05C176.26 33.06 179.99 29.22 184.78 26.53C189.57 23.83 195.1 22.49 201.38 22.49C205.63 22.49 209.36 22.98 212.57 23.95C215.78 24.93 218.53 26.29 220.81 28.03C223.09 29.77 224.86 31.8 226.12 34.14L226.88 34.14L227.44 23.5L245.24 23.5L245.24 88L226.49 88L226.49 77.04L225.74 77.04C223.73 80.74 220.53 83.68 216.14 85.87C211.75 88.07 206.84 89.16 201.4 89.16ZM207.09 74.89C211.12 74.89 214.58 74.1 217.49 72.5C220.39 70.91 222.61 68.78 224.13 66.13C225.66 63.47 226.42 60.54 226.42 57.35L226.42 53.83C226.42 50.66 225.66 47.78 224.13 45.21C222.61 42.63 220.39 40.58 217.49 39.05C214.58 37.52 211.12 36.76 207.09 36.76C203.4 36.76 200.17 37.49 197.39 38.95C194.62 40.42 192.44 42.57 190.86 45.41C189.28 48.24 188.49 51.71 188.49 55.8C188.49 59.78 189.26 63.21 190.8 66.07C192.35 68.94 194.51 71.13 197.29 72.63C200.08 74.14 203.34 74.89 207.09 74.89ZM282.2 89.27C277.43 89.27 273.08 88.49 269.18 86.94C265.28 85.38 261.91 83.13 259.07 80.18C256.24 77.23 254.06 73.69 252.53 69.57C251.01 65.44 250.24 60.84 250.24 55.78C250.24 48.97 251.58 43.07 254.24 38.07C256.92 33.07 260.67 29.2 265.51 26.45C270.36 23.71 275.97 22.33 282.36 22.33C286.01 22.33 289.41 22.81 292.54 23.77C295.67 24.72 298.42 26.1 300.78 27.91C303.13 29.72 304.98 31.9 306.32 34.46L307.11 34.46L307.11 0L325.86 0L325.86 88L307.96 88L307.5 77.22L306.71 77.22C304.83 80.76 301.83 83.66 297.73 85.9C293.63 88.14 288.45 89.27 282.2 89.27ZM287.92 75C291.84 75 295.24 74.25 298.11 72.77C300.97 71.28 303.18 69.21 304.72 66.55C306.26 63.89 307.04 60.86 307.04 57.45L307.04 54.15C307.04 50.71 306.26 47.68 304.72 45.07C303.18 42.45 300.99 40.39 298.14 38.91C295.31 37.42 291.9 36.68 287.92 36.68C284.04 36.68 280.69 37.43 277.87 38.94C275.06 40.44 272.89 42.62 271.38 45.46C269.86 48.3 269.11 51.74 269.11 55.78C269.11 59.73 269.86 63.15 271.38 66.04C272.89 68.92 275.06 71.13 277.87 72.68C280.69 74.23 284.04 75 287.92 75ZM369.19 89.11C361.26 89.11 354.45 87.73 348.76 84.98C343.06 82.23 338.69 78.38 335.63 73.44C332.57 68.49 331.03 62.71 331.03 56.1C331.03 49.08 332.61 43.07 335.75 38.06C338.9 33.04 343.34 29.19 349.09 26.5C354.84 23.8 361.58 22.45 369.32 22.45C377.84 22.45 384.99 24 390.76 27.1C396.52 30.19 400.76 34.54 403.47 40.14C406.18 45.74 407.17 52.34 406.44 59.96L350.66 59.96C350.78 63.39 351.64 66.28 353.26 68.64C354.88 71 357.14 72.79 360.05 74.03C362.96 75.27 366.33 75.89 370.16 75.89C374.38 75.89 378.1 75.11 381.31 73.56C384.52 72 386.54 69.97 387.39 67.48L405.86 67.48C405.04 71.99 402.96 75.86 399.61 79.09C396.26 82.33 391.98 84.81 386.76 86.53C381.54 88.25 375.68 89.11 369.19 89.11ZM350.17 50.6L349.49 49.39L388.52 49.39L387.61 50.53C387.6 47.22 386.86 44.41 385.41 42.11C383.96 39.81 381.87 38.07 379.15 36.88C376.43 35.7 373.15 35.11 369.32 35.11C365.51 35.11 362.21 35.74 359.42 36.99C356.63 38.25 354.45 40.04 352.89 42.36C351.34 44.67 350.43 47.42 350.17 50.6ZM411.76 88L411.76 23.5L428.74 23.5L429.45 34.03L430.16 34.03C431.53 30.52 433.76 27.73 436.86 25.67C439.97 23.6 443.67 22.57 447.98 22.57C449.09 22.57 450.1 22.6 451.02 22.66C451.94 22.72 452.76 22.82 453.47 22.95L453.47 39.87C452.6 39.65 451.64 39.5 450.6 39.4C449.57 39.31 448.55 39.26 447.55 39.26C444.14 39.26 441.19 39.85 438.67 41.04C436.17 42.23 434.21 44.08 432.8 46.58C431.38 49.09 430.61 52.32 430.46 56.29L430.46 88Z"

/** The k. The gap between its stem and its arm is the edge. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 72 88"
      aria-hidden="true"
      className={cn("h-7 w-auto shrink-0", className)}
    >
      <path d={STEM} className="fill-foreground" />
      <path d={ARM} className="fill-up-mark" />
      <path d={LEG} className="fill-foreground" />
    </svg>
  )
}

/*
 * kAI, the agent: the k with a bolt of lightning for its arm. The bolt and the letters are
 * drawn here only. The k of the name is the mark itself, so never set "kAI" beside the mark.
 */
const BOLT = "M55 0L78 0L61.5 26L75 26L26 66L42 36.5L31 36.5Z"
const AI =
  "M88 88L117 0L139 0L168 88L148 88L142.4 70L113.6 70L108 88ZM118.3 55L137.7 55L128 24ZM178 0L197 0L197 88L178 88Z"

/** The mark of the agent alone. What it opens is said in words beside it. */
export function KaiMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 78 88"
      aria-hidden="true"
      className={cn("h-5 w-auto shrink-0", className)}
    >
      <path d={STEM} className="fill-foreground" />
      <path d={BOLT} className="fill-up-mark" />
      <path d={LEG} className="fill-foreground" />
    </svg>
  )
}

/** The name of the agent, kAI. Its k is the mark. */
export function KaiName({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 197 88"
      role="img"
      aria-label="kAI"
      className={cn("h-7 w-auto shrink-0", className)}
    >
      <path d={STEM} className="fill-foreground" />
      <path d={BOLT} className="fill-up-mark" />
      <path d={LEG} className="fill-foreground" />
      <path d={AI} fillRule="evenodd" className="fill-foreground" />
    </svg>
  )
}

/** The whole name. The k is the mark. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 453.5 89.5"
      role="img"
      aria-label="ktrader"
      className={cn("h-7 w-auto shrink-0", className)}
    >
      <path d={STEM} className="fill-foreground" />
      <path d={ARM} className="fill-up-mark" />
      <path d={LEG} className="fill-foreground" />
      <path d={TRADER} className="fill-foreground" />
    </svg>
  )
}

/**
 * One huge k, cropped by the box it is in. The box needs `relative isolate
 * overflow-hidden`. Without a colour of its own it takes the colour of the text.
 */
export function CroppedMark({
  className,
  armClassName,
}: {
  className?: string
  /** For the few places where the arm is mint. */
  armClassName?: string
}) {
  return (
    <svg
      viewBox="0 0 72 88"
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute -z-10 max-w-none fill-current",
        className
      )}
    >
      <path d={STEM} />
      <path d={ARM} className={armClassName} />
      <path d={LEG} />
    </svg>
  )
}

/** The k while something loads: its arm runs through. What loads is said in words beside it. */
export function LoadingMark({ className }: { className?: string }) {
  const id = React.useId()
  return (
    <svg
      viewBox="0 0 72 88"
      aria-hidden="true"
      className={cn("h-10 w-auto shrink-0", className)}
    >
      <clipPath id={id}>
        <path d={ARM} />
      </clipPath>
      <path d={STEM} className="fill-foreground" />
      <path d={LEG} className="fill-foreground" />
      <path d={ARM} className="fill-raised" />
      <g clipPath={`url(#${id})`}>
        <path data-slot="slab" d={ARM} className="animate-slab fill-up-mark" />
      </g>
    </svg>
  )
}

/** Three arms of the k that light up in turn, where `LoadingMark` is too large: in a line of text or a button. */
export function LoadingSteps({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 7 32 14"
      aria-hidden="true"
      className={cn("h-2 w-auto shrink-0 fill-current", className)}
    >
      {[0.4, 8.4, 16.4].map((x, step) => (
        <path
          key={x}
          d={`M${x} 20l9.6-12h5.6l-9.6 12Z`}
          className="animate-step"
          style={{ animationDelay: `${step * 150}ms` }}
        />
      ))}
    </svg>
  )
}
