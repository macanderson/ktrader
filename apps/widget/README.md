# The widgets

How the bots do, on the Home Screen of an iPhone and the desktop of a Mac: whether they run, what
they made today, in 7 days and in all, and what the open trades stand at, for real money and for
paper. Swift and WidgetKit, one code for both. ADR 0008 says why it is native and has a key of its
own, which only reads. The app also opens the whole site, with the site's own sign-in (ADR 0011).

| Folder    | What lives there                                                                     |
| --------- | ------------------------------------------------------------------------------------ |
| `Shared/` | The answer of the server, the key, the request, amounts, colours, the k, the numbers |
| `App/`    | The app: takes the setup code, shows the numbers live and opens the site             |
| `Widget/` | The widget in three sizes, and when it asks again                                    |
| `Tests/`  | Tests, and `summary.json`: one answer that the tests of the web app hold to as well  |
| `Config/` | The settings of the build, and what each app may do                                  |

A file in these folders belongs to its target by being there. The project does not list files.

## Where the numbers come from

`GET /api/bots/summary` (`apps/web/app/api/bots/summary/summary.ts`), with `KTRADER_WIDGET_TOKEN`.
Never put `AGENT_ACCESS_TOKEN` in here: it can trade. A new field goes into the server first, then
into `Shared/Summary.swift` and `Tests/summary.json`.

A widget asks every 15 minutes, and iOS may make that longer. The arrow in its corner asks at once.
The app asks every 30 seconds while it is open.

## The site in the app

"Open ktrader" shows `https://ktrader.app` in a web view: over the numbers on an iPhone, in a window of
its own on a Mac (`App/SiteView.swift`). `Shared/Site.swift` says which addresses stay in the app.
Every other one goes to the browser or to the app it belongs to.

The site's sign-in and the setup code know nothing of each other: the site keeps its session in a
cookie for 30 days, and whoever is signed in can do there whatever the site can. Never hand the
widgets' key to the web view. "Disconnect" removes both. A web view has no service worker, so the
site's notifications do not work in there.

## The logo, the icon and the start screen

`docs/brand/source/apple.py` draws them all from `docs/brand/source/brand.py`: run it there after a
change of the logo, and never edit the files. iOS shows `StartMark` on `StartGround` before the app
runs (`UILaunchScreen` in `Config/App-Info.plist`), and `App/Splash.swift` goes on from the same
place: the arm of the k strikes, then the name follows. A tap skips it. Mint is for money and the logo only, never for a button or a link.

## Install it

Needs Xcode and an Apple Account. With a free one Apple lets the app run for 7 days, then press Run
again. With the paid developer program it runs for a year.

1. In Xcode, Settings, Apple Accounts: sign in.
2. Open `apps/widget/ktrader.xcodeproj`. Under Signing & Capabilities pick your team for `ktrader`
   and for `KtraderWidgets`. To keep that out of Git, write it into `Config/Team.xcconfig` instead:

   ```
   DEVELOPMENT_TEAM = <the 10 characters of your team>
   KTRADER_ID = <an id of your own, when Apple says that this one is taken>
   ```

3. Pick your Mac or your iPhone at the top and press Run. An iPhone has to be connected once, with
   Developer Mode switched on in Settings, Privacy & Security.
4. Make the key: `node scripts/agent-access.mjs --widget`. It copies a setup code. It needs the AWS CLI,
   signed in with `aws login --profile ktrader --region us-east-2`, and restarts the backend when
   that does not know the key yet.
5. Open ktrader and press Paste. What you copy on a Mac can be pasted on an iPhone.
6. iPhone: hold the Home Screen, Edit, Add Widget, ktrader. Mac: right-click the desktop, Edit
   Widgets, ktrader.

A lost phone: `node scripts/agent-access.mjs --widget --new`, then paste the new code where you
still want it.

## Check a change

CI builds both apps and runs the tests: `.github/checks/widgets.sh`, which runs on any Mac. In a Debug build
a setup code may name `http://localhost`, for a stand-in of the server. The site is then there too.
