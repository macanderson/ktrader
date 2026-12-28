import type { Metadata, Viewport } from "next"
import { JetBrains_Mono, Mona_Sans } from "next/font/google"

import "@ktrader/ui/globals.css"

import { LiveFeed } from "@/components/live-feed"
import { ServiceWorker } from "@/components/service-worker"
import { ThemeProvider } from "@/components/theme-provider"
import { START_SCREENS } from "@/lib/public-files"
import { THEME_COLORS } from "@/lib/theme-colors"

// The width axis makes the headlines wider than the text.
const monaSans = Mona_Sans({
  subsets: ["latin"],
  axes: ["wdth"],
  variable: "--font-mona-sans",
})

const jetBrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
})

export const metadata: Metadata = {
  title: { default: "ktrader", template: "%s · ktrader" },
  description:
    "The price is wrong. Signals and bots for Kalshi: live odds, edges after fees and order flow.",
  applicationName: "ktrader",
  appleWebApp: {
    capable: true,
    title: "ktrader",
    // Dark on light and light on dark. The other styles only suit one of the themes.
    statusBarStyle: "default",
    startupImage: START_SCREENS,
  },
  // The picture is app/opengraph-image.png.
  openGraph: { siteName: "ktrader", type: "website" },
  twitter: { card: "summary_large_image" },
  // Prices are not phone numbers.
  formatDetection: { telephone: false },
}

export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: THEME_COLORS.light },
    { media: "(prefers-color-scheme: dark)", color: THEME_COLORS.dark },
  ],
}

/**
 * What every screen shares: the theme and the live data. Each part of the app
 * brings its own frame: `(app)` the rail and the status bar, `settings` its
 * sidebar, `sign-in` none. Live data stays up on the way from one to another.
 */
export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${monaSans.variable} ${jetBrainsMono.variable}`}
    >
      <body>
        <ThemeProvider>
          <LiveFeed>{children}</LiveFeed>
        </ThemeProvider>
        <ServiceWorker />
      </body>
    </html>
  )
}
