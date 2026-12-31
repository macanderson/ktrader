import type { MetadataRoute } from "next"

import { THEME_COLORS } from "../lib/theme-colors"

const png = (src: string, size: number) => ({
  src,
  sizes: `${size}x${size}`,
  type: "image/png",
})

/** Pages a long press on the app's icon leads to. */
const shortcut = (name: string, url: string, description: string) => ({
  name,
  url,
  description,
  icons: [png(`/shortcut-${name.toLowerCase()}.png`, 96)],
})

/** Lets a phone put ktrader on its home screen and open it without browser bars. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "ktrader",
    short_name: "ktrader",
    description:
      "Live odds, edges after fees, order flow and trading bots for Kalshi's short contracts.",
    lang: "en",
    dir: "ltr",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: THEME_COLORS.dark,
    theme_color: THEME_COLORS.dark,
    categories: ["finance"],
    icons: [
      { ...png("/icon-192.png", 192), purpose: "any" },
      { ...png("/icon-256.png", 256), purpose: "any" },
      { ...png("/icon-384.png", 384), purpose: "any" },
      { ...png("/icon-512.png", 512), purpose: "any" },
      { ...png("/icon-maskable-192.png", 192), purpose: "maskable" },
      { ...png("/icon-maskable-512.png", 512), purpose: "maskable" },
      { ...png("/icon-monochrome-512.png", 512), purpose: "monochrome" },
    ],
    shortcuts: [
      shortcut("Home", "/", "Your accounts and every market your bots trade"),
      shortcut("Markets", "/markets", "Every contract type"),
      shortcut("Bot", "/bot", "What the bot is doing"),
      shortcut("Journal", "/journal", "Every call and its result"),
    ],
  }
}
