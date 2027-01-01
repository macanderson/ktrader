---
status: accepted
date: 2026-12-31
decided-by: the owner
supersedes: none
superseded-by: none
reservation: 1b5b5e93bf935ba621ffa05e84f05f1db230753d
---

# ADR 0014: Experiments with their readings, and strategies with their versions, are kept in Postgres

## Context

The registry of experiments (migration 0015) says what was tested and how it ended. It does not
say what was going to be tested before the first number was seen, so a plan could follow its
result, and it has no link to the strategy versions that came out of it. A strategy version
exists only as code in `packages/core/src/strategy/catalog.ts`: a new one needs a deploy, and why
somebody believes in it stands in no record. The Lab needs both in one place.

## Decision

The official record of a strategy and its versions is, in the owner's words of 31 December 2026,
"Postgres with the code catalog imported". Experiments stay in the registry, which grows. There is
no second one. Migration 0016 and `packages/db/src/schema-lab.ts` hold the schema:

- `experiments` gets its plan: twelve fields that may be null. The fingerprint stays as it is, so a
  plan never makes the same test a new one. A test on new days is a new experiment with `follows_id`.
- `experiment_readings`: one row for each measurement, only ever added. The first one fixes the
  plan. One judge reading begins, and each later one names the one that it corrects.
- `experiment_steps`: what is done on the way, a list that is written again.
- `strategies` and `strategy_versions`: a version holds its body without a size, as `StrategyBody`
  with its schema version and `contentHash`. An account has each body once. Nothing of a version
  changes but the day it was published and the day it was withdrawn, each set once.
- `experiment_strategies`: which experiment tests a version, produced it or argues against it.

Triggers hold these rules for every login, the owner of the tables too. An experiment cannot be done
with a verdict that says the opposite of its judge reading. `unclear` is never the opposite: a value
can reach the bar and still be luck.

Until the catalog is imported, bots and pages read the code catalog as before.

## Options considered

- **The code catalog stays the record.** Each version then needs a deploy, and no account but the
  owner's could ever have one.
- **Versions in the document store.** It cannot refuse a change, a second copy of a body or a link
  to something that is not there.
- **A registry of its own for the Lab.** Two places would then say what was tested already.
- **The rules only in the store functions.** Then a script or a wrong query could change a reading.
- **The plan in the fingerprint.** Every row would get another one, and the same test would pass as
  new with one other word in its plan.

## Consequences

- A reading or a finished step from before this store is imported with the time it had. The database
  writes down when a reading was added (`added_ts`), so one with an earlier time always shows.
- A reading that was wrong stays, and the one that corrects it says so.
- An experiment that is done is set back to running before a judge reading against it is added.
- An experiment, a strategy or a version with something hanging off it cannot be deleted. A
  strategy is retired and a version withdrawn. A bot that trades one goes on.
- `strategies` and `strategy_versions` belong to an account, the rest to a person in an account like
  every table from before accounts. So `origin_experiment_id` has no foreign key: the store checks it.
- The import has to keep the ids, the numbers and the hashes of the catalog, because bots, orders and
  results name them.
