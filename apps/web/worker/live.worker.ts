/** The worker of the live pages. Everything it does is in `session.ts`. */
import "../lib/no-eval"
import type { ToWorker, Update } from "../lib/live/messages"
import { createLiveSource } from "./live-source"
import { createPracticeSource } from "./practice-source"
import { startSession } from "./session"
import type { Session } from "./session"

/** The part of a worker's own scope that is used here. TypeScript only knows that of a page. */
interface WorkerScope {
  onmessage: (event: MessageEvent<ToWorker>) => void
  postMessage(update: Update): void
}

const scope = globalThis as unknown as WorkerScope
let session: Session | null = null

scope.onmessage = ({ data }) => {
  if (data.type !== "start") return session?.receive(data)
  const { origin, practice, settings, visible } = data
  session?.stop()
  session = startSession({
    settings,
    visible,
    createSource: (engine, of) =>
      practice
        ? createPracticeSource(engine)
        : createLiveSource(engine, {
            origin,
            of,
            onSignedOut: () => scope.postMessage({ signedOut: true }),
          }),
    post: (update) => scope.postMessage(update),
  })
}
