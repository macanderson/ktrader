/** One thing in the middle of the screen, with nothing of the app around it: signing in, a wrong address. */
export function StandAlone({ children }: { children: React.ReactNode }) {
  return (
    <main
      id="content"
      className="grid min-h-dvh place-items-center px-4 pt-[max(2.5rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))]"
    >
      <div className="w-full max-w-md">{children}</div>
    </main>
  )
}
