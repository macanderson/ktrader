/**
 * @ktrader/live: the hub that joins Kalshi and the exchanges into one stream of
 * `LiveEvent`s. The web app's stream, the scheduled jobs and the bot all listen
 * to it. Server only.
 *
 * Import by path:
 * - `open-hub`: a hub ready to start, with or without a key.
 * - `shared`: one hub for a whole process, started by its first listener.
 * - `stream`: a listener turned into server-sent events for one browser.
 * - `hub`: the hub itself, with everything it talks to passed in.
 */
export {}
