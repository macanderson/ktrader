/**
 * Every file the browser, the phone or a link preview asks for before anybody
 * has signed in. They come from docs/brand/pwa and say nothing about a market.
 * The owner lock lets exactly these addresses through.
 */

/** Start screens of the installed app, one for each iPhone and iPad: width, height and pixel ratio. */
const SCREENS = [
  [440, 956, 3],
  [430, 932, 3],
  [428, 926, 3],
  [420, 912, 3],
  [414, 896, 3],
  [414, 896, 2],
  [402, 874, 3],
  [393, 852, 3],
  [390, 844, 3],
  [375, 812, 3],
  [375, 667, 2],
  [1032, 1376, 2],
  [1024, 1366, 2],
  [834, 1210, 2],
  [834, 1194, 2],
  [820, 1180, 2],
  [810, 1080, 2],
  [744, 1133, 2],
] as const

export const START_SCREENS = SCREENS.map(([width, height, ratio]) => ({
  url: `/splash/${width * ratio}x${height * ratio}.png`,
  media: `(device-width: ${width}px) and (device-height: ${height}px) and (-webkit-device-pixel-ratio: ${ratio}) and (orientation: portrait)`,
}))

export const OFFLINE_PAGE = "/offline.html"
export const NOTIFICATION_ICON = "/icon-192.png"
export const NOTIFICATION_BADGE = "/notification-badge-96.png"

export const PUBLIC_FILES: ReadonlySet<string> = new Set([
  // Next serves these from the app folder.
  "/favicon.ico",
  "/icon.svg",
  "/apple-icon.png",
  "/opengraph-image.png",
  "/manifest.webmanifest",
  // These are in the public folder.
  "/sw.js",
  OFFLINE_PAGE,
  NOTIFICATION_ICON,
  NOTIFICATION_BADGE,
  "/icon-256.png",
  "/icon-384.png",
  "/icon-512.png",
  "/icon-maskable-192.png",
  "/icon-maskable-512.png",
  "/icon-monochrome-512.png",
  "/shortcut-home.png",
  "/shortcut-markets.png",
  "/shortcut-bot.png",
  "/shortcut-journal.png",
  ...START_SCREENS.map(({ url }) => url),
])
