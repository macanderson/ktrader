/** Lets a page open the agent's drawer with one of the conversations. The drawer is on every page. */
type Listener = (conversation: string) => void

let listener: Listener | null = null

/** For the drawer. A page that was left stays in the document, so the newest one listens. */
export function onOpenChat(next: Listener): () => void {
  listener = next
  return () => {
    if (listener === next) listener = null
  }
}

export const openChat: Listener = (conversation) => listener?.(conversation)
