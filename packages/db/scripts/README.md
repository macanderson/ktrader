# How the tables change

The app never changes a table. It compares the database with its own list of
migrations when it starts, and does not use a database that lacks something it
needs. Tables change in one step, the **deploy step**, which runs before the new
code is live and with a login of its own.

| Login              | Who signs in with it                     | What it may do                          |
| ------------------ | ---------------------------------------- | --------------------------------------- |
| `ktrader_migrator` | Only the deploy step                     | Owns the tables: makes and changes them |
| `ktrader_runtime`  | The web app and the bot (`DATABASE_URL`) | Reads and writes rows, nothing else     |

`ktrader_runtime` may also `vacuum` three tables of the journal, since migration 0013.
Neither sees the rows of a customer by itself. For that, both can take one of two roles
for the length of a transaction: `ktrader_app` sees one account, `ktrader_operator` all
of them. `src/tenancy.ts` is the only way to take one. A migration that changes rows of
customers has to take `ktrader_operator` too.

## The deploy step

**An update of the backend runs it for you.** `ktrader-web update <commit>`
(`apps/web/deploy/aws/ktrader-web.sh`) runs `migrate-live.ts --server` in the image of the new
version, before that version starts. The servers do it by themselves some minutes after a merge
(`docs/web-on-aws.md`, "New versions"). When a migration fails, the version before stays live.
Correct the migration, merge and update again. Only an image that was built from main changes
the tables. The step needs a database and ends with 1 without one. A build on Vercel changes none.

**Going back.** `ktrader-web update <older commit>` keeps the new tables, and the older version
works with them. When you revert a pull request that had a migration, keep the
migration's files: without them the next new migration stops every update.

The version that is live must still work with the new tables, because it runs on until
the new one has started. So take something away in two steps: first the code that uses it,
then the column, in a later pull request.

Merging does not update the bot's server. Update it after the backend, so
that it finds the tables it needs.

By hand on the backend's server, `sudo ktrader-web migrate` applies the migrations of the version
that runs there. For another database, from the root of the repository, on the commit you want,
on a machine that reaches that database:

```bash
read -rs DATABASE_OWNER_URL && export DATABASE_OWNER_URL
pnpm --filter @ktrader/db migrate --check
pnpm --filter @ktrader/db migrate
unset DATABASE_OWNER_URL
```

The first line waits for the connection string and does not show it: paste it and
press Enter. `--check` only looks, and lists what is still to apply. The next line
applies it. Running it twice does no harm. Both say first which database they are in.

**A database without ktrader's migrations is refused**, by these two lines and by an update
of the backend, and nothing in it is changed: a wrong connection string would else make
ktrader's tables in a database that belongs to something else. Only for a database that is new
and meant for ktrader, add `--new-database`, once: to both lines, or on the server
`ktrader-web update <commit> --new-database`. Never add it to get past a refusal that you did
not expect: check the connection string.

It stops, and changes nothing, when the two lists do not agree. The message names
the migration:

- **"was never applied, but a newer one was"**: it was merged after a newer one.
  Delete it and generate it again, so that it is the newest.
- **"its text has changed since"**: somebody edited a migration that was already
  applied. Put the old text back and make a new migration.
- **"has a migration of ... that this code does not have"**: it was applied from a
  branch that is not merged. Merge that branch first.

Each migration is one transaction. One that fails leaves nothing behind, and those
before it stay. `CREATE INDEX CONCURRENTLY` cannot run in a transaction, so it
cannot be in a migration yet.

## Making a migration

1. Change `src/schema.ts`. From `packages/db`: `npx drizzle-kit generate --name <what it does>`.
2. Read the SQL. Add a rule for old rows as `NOT VALID`, and `VALIDATE` it in the
   next migration (`npx drizzle-kit generate --custom`), so that reading a large
   table does not hold up the app.
3. `node scripts/embed-migrations.mjs`.
4. `node packages/db/scripts/check-order.ts`, from the root, refuses a migration
   that is dated earlier than the newest one on `origin/main`.

`CAN_WAIT` in `src/client.ts` lists migrations that the code runs without. Every
other one has to be in the database first.

## Making the two logins, once

For a new database on the machine of `terraform/live/data` (its `README.md` says how to get there
and who reaches it). The migrations make the roles of "How the tables change" themselves, but none
that can sign in.

1. On the machine of the database, `sudo -u postgres psql`: the login that applies the migrations,
   and the database, which is its own. Make each password with `echo "Kt1-$(openssl rand -hex 24)"`:
   an address takes it as it is. `\password` asks for it and leaves it in no history. Keep it in
   your password manager.

   ```
   CREATE ROLE ktrader_migrator LOGIN CREATEROLE;
   \password ktrader_migrator
   CREATE DATABASE ktrader OWNER ktrader_migrator;
   ```

2. Put both addresses into Parameter Store, each a `SecureString`: `/ktrader/web/DATABASE_OWNER_URL`
   with `ktrader_migrator`, and `/ktrader/web/DATABASE_URL` with `ktrader_runtime` and the password
   that step 4 gives it. `docs/web-on-aws.md`, "Our own Postgres", has the form of an address. The
   host is `db.ktrader.internal`, and the authority's certificate is the parameter
   `/ktrader/database/CA`, which a backend server writes to `/etc/ktrader/ca/ca.pem` when it first
   boots (`terraform/live/backend/boot.sh.tpl`).

3. On a backend server, `sudo ktrader-web update <commit> --new-database` applies the migrations.
   The web app on that server can read `DATABASE_OWNER_URL` too, but no code of the app does. It
   never goes to the bot, and never into Vercel, where nothing uses it.

4. On the machine of the database, give `ktrader_runtime` its rights and its password.
   `/opt/ktrader` there holds the commit that the machine was set up from: `logins.sql` of a newer
   one is fetched as that `README.md` says under "Change what runs there".

   ```bash
   sudo -u postgres psql ktrader --set=ON_ERROR_STOP=1 < /opt/ktrader/packages/db/scripts/logins.sql
   sudo -u postgres psql
   ```

   ```
   ALTER ROLE ktrader_runtime LOGIN;
   \password ktrader_runtime
   ```

5. `sudo systemctl restart ktrader-web` on the backend's servers, one after the other, and look at
   the Journal page.
6. For the bot, put the address of `ktrader_runtime` into `/ktrader/bot/DATABASE_URL` and the
   certificate onto its server (`docs/bot-on-aws.md`), then `sudo ktrader-bot restart` there. From
   the bot's server the database lets in `ktrader_runtime` and no other login
   (`terraform/live/data/server/pg_hba.conf`).

**A database where one login owns the tables today** and the app signs in with it: run the deploy
step with that login first. The tables are about to get another owner, so then let the login go on
working, in `sudo -u postgres psql ktrader`. Without the last three words it does not:

```sql
GRANT ktrader_migrator TO <today's login> WITH INHERIT TRUE;
```

Then run `logins.sql` as in step 4. Neither new login can sign in yet, so in `sudo -u postgres psql`
let both, each with a password of its own:

```
ALTER ROLE ktrader_migrator LOGIN;
\password ktrader_migrator
ALTER ROLE ktrader_runtime LOGIN;
\password ktrader_runtime
```

Then do steps 2, 5 and 6 with them. When both have worked for a day, give the old login a new
password with `\password`, so that no old copy of its address works any more. Until then the old
address goes back into the parameters.

**A database that was moved with `pg_dump`** arrives without the roles of the tenants given to the two
logins: `permission denied to set role "ktrader_operator"`. The deploy step says so as well. In
`sudo -u postgres psql ktrader`, this line alone mends it. It locks no table, and nothing has to start
again. All of `logins.sql` mends it too, but locks every table while it runs:

```
GRANT ktrader_app, ktrader_operator TO ktrader_runtime, ktrader_migrator WITH INHERIT FALSE, SET TRUE;
```

**A new password for one of them:** `\password` in `psql` on the machine of the database, then the
parameters that hold the address, then restart what reads them.

## On a real Postgres, before a merge

Every test runs on PGlite, which has one session. CI's task `migrations` (`.github/checks/migrations.sh`) also runs
`upgrade-check.ts` on a Postgres of the version of production, when a change touches this
package: the database as the commit before left it, with rows and with both logins, takes the
new migrations from two deploy steps at once. It fails with the name of the migration that does
not apply. The top of the file says how to run it on a server of your own.

A migration is only tried against the rows that are there, so every table has one in
`sample-rows.ts`. A new table gets its row in the pull request that makes it:
`src/upgrade-check.test.ts` fails with its name until then. The check takes each row from the
commit before. So a new column is tried against the rows that are on main already, and a
value that a migration has to survive (a word that a new rule refuses, say) is merged into
`sample-rows.ts` before the migration: in the same pull request it is not used.
