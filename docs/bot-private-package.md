# The bot with a private package

How a strategy that goes by the odds of `@macanderson/ktrader-contracts` gets to the bot's
server, and what the package and the prices have to bring. What runs today is in `docs/bot.md`,
"Strategies that go by a package". How the image gets to the server is from "The image" on. None of that has
run on AWS yet.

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
- `UnderlyingSeconds` (`apps/bot/src/underlying-seconds.ts`) does this for every row of `UNDERLYING_CHARTS` with a
  chart of seconds. It begins when a strategy of a package first looks at a contract whose `MarketSpec.coin` is such a
  row, with what the chart has of the time before. Each thread that trades asks Kalshi once a minute for each of
  them, and once more when the answer lacks the second in which the minute ended. An underlying without such a row has
  no live price yet.
- The seconds go to the package by way of the thread's desk (`Desk.hear`). Until one has come, and from 63 seconds
  after the newest one on (`RATE_SILENCE`), the desk opens nothing on contracts about that underlying, whatever the
  package says. So a turn on the minute never buys by the price of the minute before.

**A package that suits a thread that trades.**

- One contract type knows its contracts by their tickers (`readTicker`), and its model keeps one state for each
  underlying. All bots of the process share that model.
- Without all that it needs, it gives null and says why in `ContractView.why`, without a full stop.
- It hears every reading that any thread of the process has sent, in order. One that is made anew hears them
  again: every second of the last 2 hours, and the last one of each minute of 3 days (`package-readings.ts`).
- What it cannot hear is its memory: saved state, and minutes from before the process began. It takes that in
  with the optional `SignalModel.remember`, in the package's own form, and hands it back with `toSave` when there is
  something to save. Until it has a memory it has no odds and says why.
- The process with the packages reaches no store. It says on a channel of its own that it wants the memory, and
  a process that neither trades nor gives odds answers with it and with the readings since it was made
  (`package-memory.ts`, messages `wants`, `memory` and `state`). "The memory of a model" below says how.
- Heavy work is done in parts, one underlying at a `read`. Meanwhile the other contracts of the package have
  no odds for that long. A minute without any answer ends the process.
- At a turn on the whole minute the bot waits up to 4 seconds for a reading from the end of that minute, and a turn
  without odds stays open for 5. So a price that comes a second late is in time.
- `modelVersion` changes whenever the odds would. A strategy names the version it was made for, and another one
  is refused.
- It is plain JavaScript in one file, with all that it uses inside. The bundled process reads no TypeScript.

## The memory of a model

A model that needs weeks of the past, or work of seconds, gets it from its own package: `ContractType.memory`
(`packages/core/src/platform/memory.ts`) has one function, `make`. It gets what it gave last, a way to the past and
the time, and gives the new memory and when to call it next, such as after the close of a day.

- **Who calls it.** `package-keeper.ts` in a process of its own (`package-memory-main.ts`). The first thread of the
  bot starts it when a model first `wants` its memory. A bot in which no strategy goes by such a package has
  no such process, and reads and saves nothing of this.
- **Where it is kept.** `memories/<contract type>/<modelVersion>.json.gz` in the store of the bot. Each version has its
  own and is never given another's, so two versions can be tried side by side. To begin anew, publish a new version.
  A damaged document is never written over: the log says so, and somebody has to look.
- **The past.** `past.minutes` gives the last value of each minute of an underlying. It takes the days that the job
  `underlying-values` saved, and asks Kalshi for what is not saved yet. `past.contracts` gives the finished contracts of
  a series with their results and the prices of each minute, from Kalshi, its archive too. So a memory that is days
  behind, because no strategy used it, catches up by itself. It reads at the pace of `quickRest`.
- **The same odds after a restart.** The memory goes to the model with every second that its underlyings
  (`ContractType.underlyings`) had since `sinceTs`. A running model gets a newer one without them. When the
  live price lacks the reading of a whole minute, it asks for its memory again, because what is missing comes with it.
- **When making it fails,** the last one stays, the log says why, and it is tried again every minute. What is missing
  for good is told in `problem`. The model knows how old its memory is and says when it is too old.
- **When saving it fails,** the models get the new one all the same. The log says that it is not saved, and only the
  saving is tried again every minute.
- **What it can do to the bot.** No bot goes with a package that needs too much memory, hangs or crashes: its process
  ends alone, and is started again (`package-bridge.ts`). A `make` that takes longer than 30 minutes (`MAKE_MS`) is
  ended with it, said in the log, and tried again. Until then no model gets newer numbers. So keep `make` small, and
  test it on the longest past that it can be given. The list of what a process gets holds no key for Kalshi, but it is
  no wall against code that sets out to read the bot's own memory or files.
- A package without `memory` can save what its model learns with `SignalModel.toSave`, and gets that back.

## The image

The public image has no package. A second one is made on top of it:

1. The workflow `release.yml` of the private repository checks out a commit of `main` here, fetches the public
   image that CI made of that commit, which is the proof that it passed, and adds the package at an exact version
   with `deploy/Dockerfile`. It gives the image two labels, `commit` (the full hash here) and `package` (the exact
   version).
2. Before it pushes, `scripts/check-image.sh` starts `bundle/package-odds-main.mjs` of the image with
   `CONTRACT_PACKAGES` set and no network, and asks about a contract of each contract type. A package that is not
   installed, cannot be loaded or cannot be used, such as one without a contract type, fails the release. So does a
   contract type for which `scripts/probe-tickers.json` there names no ticker that it accepts.
3. It pushes the image to the private registry on AWS (ECR, `ktrader/bot`), tagged
   `<version>-<12 characters of the commit>-<run>-<attempt>`. It signs in with a short-lived token for its role.
   No password of a registry exists that could leak.
4. The server fetches it with the role of the machine. That login is removed after each fetch.

So the package is in the private repository, its CI, the private registry and the server, and nowhere else.
Anybody who can read this repository sees the name of the package and no more.

## The server

Everything here holds only with the parameter `/ktrader/bot/BOT_IMAGES`, the address of the repository in the
registry. It has the number of the AWS account in it, so it is never written here. Without the parameter the server
takes the public images as `docs/bot-on-aws.md` says.

- **Parameter Store.** The script asks for `BOT_IMAGES` and `CONTRACT_PACKAGES` once, for some seconds at most, and
  keeps a file in `/var/lib/ktrader-bot` for each that it found (`bot-images`, `contract-packages`). With the file,
  no answer means that no image is fetched, `update` changes nothing, and a start with packages waits for the next
  try. Without the file, no answer counts as "not there", so a server that never had them does not depend on the
  answer. **So the first minute after you set `BOT_IMAGES` is open:** until the server has looked once, an `update`
  while Parameter Store is silent takes a public image. Step 5 says how to see that it has looked. A parameter
  that is deleted takes its file along.
- **Right.** `PrivateImage` in `apps/bot/deploy/aws/stack.yaml`, and in the recorder's stack for a server with an
  alarm address, lets the role read the one repository `ktrader/bot` and ask for a login. It cannot push.
- **Settings.** `ktrader-bot secrets` writes `CONTRACT_PACKAGES` from the parameter of that name into the bot's
  settings at every start, whenever it is set. An image without packages loads none.
- **New versions.** Once a minute the server lists the repository and walks `main` from the newest commit down to
  the code that trades, at most 500 commits. It fetches a release by its digest, checks both labels against its tag
  and signs out. It fetches no public image. A registry that refuses or does not answer is said on the Bot page.
- **Which is newer.** Another commit that changes the bot, or the same code with a higher version of the package
  (`1.1.0-rc.1` is before `1.1.0`). Of the releases of one code the highest version counts, on whichever of its
  commits it is. Releasing the same version again changes nothing.
- **Wrong labels.** An image whose labels do not say what its tag says is not used and not fetched again (its
  digest is kept in `/var/lib/ktrader-bot/bad-images`). The Bot page says so while it would be the newest.
- **No build.** An image that the server builds has no package. `ktrader-bot update <commit>` takes the private
  image of that commit, or, when it has none, of a released commit that makes the same bot, and says which. So the
  command that the Bot page shows works after a release of the same code. When there is neither, it changes
  nothing. It also refuses a commit from before private images, whose script would install the public one. A move
  by click needs no such check: the server offers only releases of newer code or of the code that trades, and
  "Go back" keeps the script that runs. `ktrader-bot install` on a new server still builds the public image, and
  the Bot page then offers the private one.
- **Versions.** Where a version has a package, `release.json` (`packages/db/src/bot-release.ts`) and the move that
  the page asks for name it beside the commit (`packages/core/src/release.ts`). The page, `bot_status`,
  `ktrader-bot status` and `check` show it. One commit can so be there twice, and "Go back" and the move go between
  the two in both directions.
- **Mixed ages.** A script from before this reads the commit alone and ignores the rest. A page from before this
  names the commit alone, which moves when only one version of that commit is ready or before, and else says to
  name the package. A document without a package reads as it always did.

The checks are `.github/checks/bot-releases.sh` (without the parameter) and `.github/checks/bot-private-images.sh`
(with it), both against stand-ins for Docker and AWS.

## How a running bot keeps its version

- A fetched image becomes `ktrader-bot:next` and nothing else. The places a and b keep theirs until somebody
  moves the bots on the Bot page or with the capability.
- A move keeps each bot's strategy, run and books. A strategy of a package that has another `modelVersion` in the
  new image buys nothing after the move and says so. So its new version is published first and chosen in
  the window of the move.
- A bot without such a strategy never starts the processes for it, in either image.
- A new value of a parameter is read at the next start of a container, and no running one sees it.

## How it is undone

| What is wrong                   | What undoes it                                                                                       |
| ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| The new version as a whole      | "Go back" on the Bot page: the other place still has the image from before. It stops trading briefly |
| The package alone               | Choose another strategy, or stop that bot. The others do not notice the package                      |
| The private image as a way      | Delete `BOT_IMAGES` (below). From the next newer commit on the server fetches the public image again |
| The right of the server to read | Take `PrivateImage` out of the stack's template and update the stack as in step 2                    |

```bash
aws ssm delete-parameter --profile ktrader --region us-east-2 --name /ktrader/bot/BOT_IMAGES
```

## What the owner does

Once, in this order. **Steps 1 to 3 can be done today. Steps 4 to 6 wait until the package exports a contract
type:** the release refuses an empty one. Steps 3 and 6 stop trading for some seconds; pick a quiet quarter of an
hour for them. The others stop nothing.

What AWS refuses is written into the server's journal and can name the role's address and the account number. Do
not paste those lines anywhere public.

**1. The registry and the role of the release.** Steps 1 and 2 of `infra/RUNBOOK.md`, of which only
`pnpm cdk deploy ktrader-shared --profile ktrader` is needed after the bootstrap. In `ktrader-contracts`, make the
environment `release` (Settings, Environments, allowed for `main` only), then:

```bash
gh variable set AWS_RELEASE_ROLE_ARN --env release -R macanderson/ktrader-contracts --body "$(aws cloudformation describe-stacks --profile ktrader --region us-east-2 --stack-name ktrader-shared --query "Stacks[0].Outputs[?OutputKey=='ReleaseRoleArn'].OutputValue" --output text)"
```

It worked when `gh variable list --env release -R macanderson/ktrader-contracts` shows it. Undo: delete the
variable. The role can add images to the repositories of the shared stack and pull them. It cannot delete one or
start anything.

**2. The server's right to read.** In an up-to-date checkout of this repository. Use `ktrader-recorder` and
`apps/recorder/deploy/aws/stack.yaml` when the bot is a guest on the recorder's server, which needs `AlarmEmail`
to be set, and `ktrader-bot` and `apps/bot/deploy/aws/stack.yaml` when it has a server of its own.

```bash
aws cloudformation create-change-set --profile ktrader --region us-east-2 \
  --stack-name ktrader-recorder --change-set-name bot-private-image \
  --capabilities CAPABILITY_IAM \
  --template-body file://apps/recorder/deploy/aws/stack.yaml \
  --parameters ParameterKey=Commit,UsePreviousValue=true ParameterKey=ImageId,UsePreviousValue=true \
    ParameterKey=AlarmEmail,UsePreviousValue=true ParameterKey=AlarmCopyEmail,UsePreviousValue=true
aws cloudformation wait change-set-create-complete --profile ktrader --region us-east-2 \
  --stack-name ktrader-recorder --change-set-name bot-private-image
aws cloudformation describe-change-set --profile ktrader --region us-east-2 \
  --stack-name ktrader-recorder --change-set-name bot-private-image \
  --query 'Changes[].ResourceChange.[Action,LogicalResourceId,Replacement]' --output text
```

It must add `PrivateImage`. If it lists `Server`, stop: something else is in the template. Then:

```bash
aws cloudformation execute-change-set --profile ktrader --region us-east-2 \
  --stack-name ktrader-recorder --change-set-name bot-private-image
```

It worked when `aws cloudformation wait stack-update-complete --profile ktrader --region us-east-2 --stack-name ktrader-recorder` ends without an error. Undo: the table above.

**3. The new script. Stops trading briefly.** "Move both bots" on the Bot page once it offers a commit with this
change, or `pnpm bot:update <commit>`. It worked when `sudo ktrader-bot check` on the server ends well and names
that commit. Undo: "Go back".

**4. The first release.** In `ktrader-contracts`: `git submodule update --remote ktrader`, raise `version` in
`package.json`, merge, then:

```bash
gh workflow run release.yml -R macanderson/ktrader-contracts --ref main
gh run watch -R macanderson/ktrader-contracts
```

It worked when the run is green and this names a tag with the new version:

```bash
aws ecr describe-images --profile ktrader --region us-east-2 --repository-name ktrader/bot --query 'sort_by(imageDetails,&imagePushedAt)[-1].imageTags'
```

Nothing changes on the server. Undo: nothing to undo.

**5. The two parameters.** From this step on the server fetches no public image: new code of the bot arrives only
with a release, whose `ktrader/` points at that code.

```bash
aws ssm put-parameter --profile ktrader --region us-east-2 --type SecureString \
  --name /ktrader/bot/CONTRACT_PACKAGES --value @macanderson/ktrader-contracts
aws ssm put-parameter --profile ktrader --region us-east-2 --type SecureString \
  --name /ktrader/bot/BOT_IMAGES --value "$(aws ecr describe-repositories --profile ktrader --region us-east-2 --repository-names ktrader/bot --query 'repositories[0].repositoryUri' --output text)"
```

The server has looked once `ls /var/lib/ktrader-bot/bot-images` on it shows the file, within some minutes; do
not run `update` before that. It worked when, within some minutes, the Bot page offers a version with the package. Else the panel "Version" under
Settings says why, and `journalctl -u ktrader-bot-releases -n 50` on the server has the details. When the page says
nothing, the release's commit is older than the code that trades: do step 4 again. Undo: delete `BOT_IMAGES`, as
above.

**6. The move. Stops trading briefly.** Press "Move both bots" when the page offers the version with the package.
It worked when `sudo ktrader-bot check` ends well and names the commit and the package. Undo: "Go back".

Each later version of the package is one release (step 4, without the submodule when the code did not change) and
one "Move both bots".
