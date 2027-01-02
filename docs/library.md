# The library of reports

K Agent makes reports that stay: `/library` lists them, each opens on a page of its own, and each can be printed or saved
as a PDF. In the code a report is an `artifact`, because "report" is already a bot's and the statement's.

## How one is made

| Step                                                                           | Where                                                      |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| The agent sends blocks that name a tool and fields, never numbers of a tool    | `artifactInput` in `packages/capabilities/src/artifact.ts` |
| The server calls those tools as whoever asks, and writes their values as words | `apps/web/server/artifacts/fill.ts`, `values.ts`           |
| A chart is drawn by `chart_draw`, whole                                        | `apps/web/server/capabilities/artifacts.ts`                |
| The version is saved, then the list of the library                             | `apps/web/server/artifacts/store.ts`                       |
| The chat shows a card                                                          | `{ type: "report" }` of `TurnSent`                         |
| The template draws it, on a screen and on paper                                | `packages/reports`, its `README.md`                        |

- **An old report never changes.** A version holds its values and the data of its charts, and is never written again. Below each
  table, each row of figures and each chart stands what was read and when. What the agent worked out itself says so.
- **The seal holds.** The tools are asked as an agent, so a report has nothing of the sealed weeks, and the line below a block says
  that they are left out, as it says what could not be read.
- **A save that broke off** leaves a version that the list does not name. The next one takes the number after it.
- **A change is a new version.** `artifact_revise` names the whole report: `keep` leaves a block with its old numbers, `again`
  reads them anew. A new name holds for all versions.
- **No HTML.** An agent cannot send any. Every look a report needs is a block of the template.
- **Not every tool is a source.** A change is none, and neither are the web, GitHub issues, papers and conversations: what strangers wrote
  would stand in a report as a fact of ktrader.

## Whose it is

A report belongs to one tenant (`docs/tenants.md`): `artifacts/<tenant>/index.json` is the list and
`artifacts/<tenant>/<id>/<version>.json` a version. Every address below takes the tenant from the session, so an address
that somebody passes on, or guesses, answers 404 to another tenant and 401 to a stranger. `tenants.test.ts` tests each form.

| Address                           | Answer                                                      |
| --------------------------------- | ----------------------------------------------------------- |
| `GET /api/artifacts`              | The list: `search`, `kind`, `days`, `sort`, `most`          |
| `POST /api/artifacts`             | Renames or deletes one                                      |
| `GET /api/artifacts/<id>`         | One version with the HTML for its frame: `version`, `ink`   |
| `GET /api/artifacts/<id>/paper`   | Its pages before they are printed: `paper`, `turn`, `cover` |
| `GET /api/artifacts/<id>/pdf`     | The same pages as a file. `save=1` downloads it             |
| `GET /api/artifacts/<id>/picture` | Its first page, small                                       |

`apps/web/server/artifacts/answers.ts` has all of them.

## Isolation

A report is shown in a frame with `srcDoc` and `SANDBOX`. It has an origin of its own, so no cookie, no storage, no session, no
way into the page around it, and its policy lets it ask for nothing. Neither stops a frame from going to another address, so
every page sends `frame-src 'self'`, which always blocks (`FRAME_HEADERS`). Nothing in the app listens to a message from it. The frame
inherits the policy of the app, which is why `font-src` has `data:` (`apps/web/server/headers.ts`).
`apps/web/e2e/library.e2e.ts` runs a hostile script in such a frame.

## Print and PDF

The PDF is made on the server with `pdf-lib` and ktrader's own fonts. Browsers differ in what they do with page numbers, repeated
heads and breaks, Safari and Firefox most of all, and none can put page numbers into a table of contents. A browser on the
server would do it, at the price of a second program of 300 MB that has to be kept safe. So ktrader lays the pages out
itself, and the same file comes out everywhere.

"Cover page and table of contents" in the dialog is checked when the report alone has 3 pages or more. What the owner told
the agent wins over that (`cover` of the report), and a click wins over both.

## Another program that wants a report

Build an `Artifact` and give it to `packages/reports`. `statementReport` in `apps/web/app/reports/report.ts` does so for the
statement. To put one into the library, call `createArtifact` of `apps/web/server/artifacts/library.ts`, or
`artifact_create`.

`docs/library/` has pictures of it, and the PDFs of two made-up reports: `one-page.pdf` and `five-pages.pdf`. Both come from
`pnpm --filter @ktrader/reports samples <folder>`.
