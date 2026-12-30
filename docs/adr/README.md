# Decision records

One file for each decision (ADR): what was decided, why, and what was turned down.
[ADR 0001](0001-record-decisions-as-adrs.md) says when to write one and why none is ever
deleted.

| To do this            | Run this                                                  |
| --------------------- | --------------------------------------------------------- |
| See all decisions     | `node scripts/adr.mjs list`                               |
| Record a decision     | `node scripts/adr.mjs new "Title"`                        |
| Change or end one     | `node scripts/adr.mjs supersede 7 "Title of the new one"` |
| Check before you push | `node scripts/adr.mjs check origin/main`                  |

They need git and Node 22, and no install.

1. Run `new` or `supersede` on your branch. It reserves the number on GitHub and writes
   the file. Never pick, change or reuse a number yourself.
2. Fill in every `TODO:`. Shorten the file name if you like, but keep its number.
3. Commit it with the work it belongs to. Until the merge you can change it freely.
4. After the merge it stays as it is. A new decision supersedes it.

If the number cannot be reserved, the script says why and writes nothing. Ask an agent
that may push to GitHub to run it.

There is no list in this file on purpose: every pull request would change it.
