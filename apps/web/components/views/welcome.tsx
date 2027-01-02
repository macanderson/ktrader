import { Panel } from "@ktrader/ui/kit/panel"

const NEXT = [
  {
    title: "Your own Kalshi account",
    detail:
      "Kalshi is the exchange where the bets are made. Yours gets connected to ktrader, and stays yours.",
  },
  {
    title: "A strategy",
    detail: "The rule that says when to buy and when to sell.",
  },
  {
    title: "A bot",
    detail: "The program that follows the strategy by itself, day and night.",
  },
] as const

/** The first page of somebody whom the owner added: nothing is theirs yet, and nothing of it is open. */
export function Welcome({ name }: { name: string }) {
  const [first = ""] = name.split(" ")
  return (
    <div className="grid max-w-2xl min-w-0 gap-y-6">
      <div>
        <h1 className="text-3xl headline">
          {first === "" ? "Welcome to ktrader" : `Welcome, ${first}`}
        </h1>
        <p className="mt-3 text-muted-foreground">
          You are signed in, and that is all there is to do for now. Your
          ktrader is still empty. It is only yours: nobody else uses it, and
          what others have does not show up here.
        </p>
      </div>
      <Panel title="What comes next">
        <ol className="grid gap-4">
          {NEXT.map(({ title, detail }, index) => (
            <li key={title} className="grid grid-cols-[1.75rem_1fr] gap-x-2">
              <span className="font-semibold text-muted-foreground tabular-nums">
                {index + 1}.
              </span>
              <div className="min-w-0">
                <p className="font-medium">{title}</p>
                <p className="text-muted-foreground">{detail}</p>
              </div>
            </li>
          ))}
        </ol>
        <p className="mt-5 border-t pt-4 text-muted-foreground">
          None of this is open yet. Whoever invited you tells you when it is.
          Until then no money is used and nothing runs in your name.
        </p>
      </Panel>
    </div>
  )
}
