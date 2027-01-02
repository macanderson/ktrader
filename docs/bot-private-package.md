# The bot with a private package: the design

How a strategy that goes by the odds of `@macanderson/ktrader-contracts` gets to the bot's
server, and what the package and the prices have to bring. What runs today is in `docs/bot.md`,
"Strategies that go by a package". **The server part below is a design: no script does it.**

## What the bot needs from others

**A live price of the underlying.** `PackageOdds.hear` (`apps/bot/src/package-odds.ts`) takes every
`LiveEvent` of the type `index` that the desk of the thread gets, and sends it along with the next question.
An underlying that is no coin comes the same way:

- `coin` is the id of the underlying, and `MarketSpec.coin` of its contracts is the same id.
- `tick.ts` is the time of the reading itself: for a value of a second, its end. It is never the time
  of the request.
- **Every second is an event of its own, once and in order**, also when a minute of them arrives at once. The last
  second of a minute is that minute's value. A second or minute that is missing is left out and not filled in.
- An old price is not sent again as if it were new. Silence is right: the model then has no odds.
- `UnderlyingRates.values(id)` in `packages/live/src/underlying-rate.ts` is a source for this. Something has to
  make the event of each second that is newer than the last one that it sent. Nothing does so yet.

**A package that suits a thread that trades.**

- One contract type knows its contracts by their tickers (`readTicker`), and its model keeps one state for each
  underlying. All bots of the process share that model.
- Without all that it needs, it gives null and says why in `ContractView.why`, without a full stop.
- It hears every reading that any thread of the process has sent, in order. One that is made anew hears them
  again: every second of the last 2 hours, and the last one of each minute of 3 days (`package-readings.ts`).
- What it cannot hear is its memory: saved state, and minutes from before the process began. It takes that in
  with the optional `SignalModel.remember`, in the package's own form, and hands it back with `toSave` when there is
  something to save. Until it has a memory it has no odds and says why.
- The thread with the packages reaches no store. It says on a channel of its own that it wants the memory, and
  somebody in another thread answers with it and with the readings since it was made (`package-memory.ts`, messages
  `wants`, `memory` and `state`). **Nobody answers yet**: that is the work of whoever makes the nightly state.
- Heavy work is done in parts, one underlying at a `read`. Meanwhile the other contracts of the package have
  no odds for that long. A minute without any answer ends the thread.
- At a turn on the whole minute the bot waits up to 4 seconds for a reading from the end of that minute, and a turn
  without odds stays open for 5. So a price that comes a second late is in time.
- `modelVersion` changes whenever the odds would. A strategy names the version it was made for, and another one
  is refused.
- It is plain JavaScript in one file, with all that it uses inside. The bundled thread reads no TypeScript.

## The image

The public image stays as it is, without the package. A second one is made on top of it:

1. The workflow `release.yml` of the private repository checks out a commit of `main` here, builds the public
   image, and adds the package at an exact version with `deploy/Dockerfile`.
2. It pushes the result to the private registry on AWS (ECR, `ktrader/bot`). It signs in with a short-lived
   token for its role. No password of a registry exists that could leak.
3. The server fetches it with the role of the machine. That login lasts 12 hours and is removed after each fetch.

So the package is in the private repository, its CI, the private registry and the server, and nowhere else.
Anybody who can read this repository sees the name of the package and no more.

### What changes in `ktrader-contracts`

- `release.yml` gives the bot's image two labels: `commit`, the full hash of the commit here, and `package`, the
  exact version. The server refuses an image without them.
- It runs for a commit here only after that commit's public image exists, which is the proof that it passed.
- `scripts/check-image.sh` stops leaving out the bot: it starts `bundle/package-odds-main.mjs` of the image as a
  thread with `CONTRACT_PACKAGES` set and no network, and asks for a contract of each contract type. An answer
  that it is not installed or could not be loaded fails the release. It prints no odds.

### What changes in `apps/bot/deploy/aws`

- `stack.yaml`: the role of the server may fetch from the one repository `ktrader/bot` and from no other
  (`ecr:BatchGetImage`, `ecr:GetDownloadUrlForLayer`, `ecr:DescribeImages`), and may ask for a login
  (`ecr:GetAuthorizationToken`). It may not push.
- `ktrader-bot.sh`, all of it only when the optional parameter `/ktrader/bot/BOT_IMAGES` is set. It holds the
  address of the private registry, which has the number of the AWS account in it, so it is never written here:
  - `secrets` writes `CONTRACT_PACKAGES` from an optional parameter of that name into the bot's settings. This is
    the one change that also holds without `BOT_IMAGES`, and it does nothing in an image without packages.
  - `fetch_image` signs in, looks for the newest image of the commit, fetches it by its digest, checks both labels and
    signs out. Without one, the next older commit is tried, as today.
  - `build` is not used: an image that the server makes itself has no package. `update <commit>` says so and ends.
  - `same`, `is_newer` and `already_trades` compare the commit and the version of the package. Today they compare
    the commit alone, so a new package on the same commit would never be seen.
  - Messages name the version of the package and nothing else of it.
- `release.json` (`packages/db/src/bot-release.ts`) gets the version of the package as an optional field, and so does
  the click that asks for a move. The Bot page shows it. A server with the old script goes on reading commits alone.

Tests come with it: the script against a stand-in for `docker` and `aws`, once without `BOT_IMAGES` with the same
commands as before, and once with it.

## How a running bot keeps its version

- A fetched image becomes `ktrader-bot:next` and nothing else. The places a and b keep theirs until somebody
  moves the bots on the Bot page or with the capability.
- A move keeps each bot's strategy, run and books. A strategy of a package that has another `modelVersion` in the
  new image buys nothing after the move and says so. So its new version is published first and chosen in
  the window of the move.
- A bot without such a strategy never starts the thread, in either image.
- A new value of a parameter is read at the next start of a container, and no running one sees it.

## How it is undone

| What is wrong                   | What undoes it                                                                               |
| ------------------------------- | -------------------------------------------------------------------------------------------- |
| The new version as a whole      | "Go back" on the Bot page: the other place still has the image from before                   |
| The package alone               | Choose another strategy, or stop that bot. The others do not notice the package              |
| The private image as a way      | Delete `BOT_IMAGES`. From the next newer commit on the server fetches the public image again |
| The right of the server to read | Take the statement out of `stack.yaml` and update the stack                                  |

## What the owner does

Nobody but the owner can sign in to AWS and GitHub for these, and the third needs a time that the owner picks:

1. In the private repository, environment `release`: set `AWS_RELEASE_ROLE_ARN` if it is not set, from the output
   `ReleaseRoleArn` of the shared stack. That stack has to exist, because it has the registry.
2. Update the bot's stack with the new right. Look at the change set first: it changes the role and replaces
   nothing. No bot stops.
3. **Pick a time** for one `pnpm bot:update <commit>`, which brings the new script. The old version trades until
   the new one is ready, and for some seconds in between nobody trades. A quiet quarter of an hour is enough.
4. Set the parameters `BOT_IMAGES` and `CONTRACT_PACKAGES` under `/ktrader/bot/`.
5. Press "Move both bots" when the page offers the version with the package.
