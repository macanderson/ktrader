import type { MetadataRoute } from "next"

import { THEME_COLORS } from "@/lib/theme-colors"

/** Lets a phone put ktrader on its home screen and open it without browser bars. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "ktrader",
    short_name: "ktrader",
    description:
      "Live odds, edges after fees and order flow for Kalshi's Bitcoin contracts.",
    start_url: "/",
    display: "standalone",
    background_color: THEME_COLORS.dark,
    theme_color: THEME_COLORS.dark,
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  }
}
