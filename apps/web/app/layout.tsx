import type { Metadata, Viewport } from "next"
import { Inter, JetBrains_Mono } from "next/font/google"

import "@ktrader/ui/globals.css"

import { LiveFeed } from "@/components/live-feed"
import { ThemeProvider } from "@/components/theme-provider"
import { THEME_COLORS } from "@/lib/theme-colors"

// The optical size axis gives large words and numbers their tighter display shapes.
const inter = Inter({
  subsets: ["latin"],
  axes: ["opsz"],
  variable: "--font-inter",
})

const jetBrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
})

export const metadata: Metadata = {
  title: { default: "ktrader", template: "%s · ktrader" },
  description:
    "Live odds, edges after fees and order flow for Kalshi's Bitcoin contracts.",
  applicationName: "ktrader",
  appleWebApp: { capable: true, title: "ktrader", statusBarStyle: "default" },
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
      className={`${inter.variable} ${jetBrainsMono.variable}`}
    >
      <body>
        <ThemeProvider>
          <LiveFeed>{children}</LiveFeed>
        </ThemeProvider>
      </body>
    </html>
  )
}
