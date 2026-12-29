/**
 * A steady beat for a page that nobody looks at. A browser slows down the timers
 * of a hidden page to one a minute, and those of its workers not. The Bot page
 * starts this only while it has to tell its owner of a buy.
 */
const BEAT_MS = 2_000

const scope = globalThis as unknown as { postMessage(beat: null): void }
setInterval(() => scope.postMessage(null), BEAT_MS)
