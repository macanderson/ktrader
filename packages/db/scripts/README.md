# How the tables change

The app never changes a table. It compares the database with its own list of
migrations when it starts, and does not use a database that lacks something it
needs. Tables change in one step, the **deploy step**, which runs before the new
code is live and with a login of its own.

| Login              | Who signs in with it                     | What it may do                          |
| ------------------ | ---------------------------------------- | --------------------------------------- |
| `ktrader_migrator` | Only the deploy step                     | Owns the tables: makes and changes them |
| `ktrader_runtime`  | The web app and the bot (`DATABASE_URL`) | Reads and writes rows, nothing else     |

Neither sees the rows of a customer by itself. For that, both can take one of two roles
for the length of a transaction: `ktrader_app` sees one account, `ktrader_operator` all
of them. `src/tenancy.ts` is the only way to take one. A migration that changes rows of
customers has to take `ktrader_operator` too.

## The deploy step

From the root of the repository, on the commit that is about to go live:

```bash
read -rs DATABASE_OWNER_URL && export DATABASE_OWNER_URL
pnpm --filter bot exec tsx ../../packages/db/scripts/migrate.ts --check
pnpm --filter bot exec tsx ../../packages/db/scripts/migrate.ts
unset DATABASE_OWNER_URL
```

The first line waits for the connection string and does not show it: paste it and
press Enter. `--check` only looks, and lists what is still to apply. The next line
applies it. Running it twice does no harm.

**Run it before you merge** a pull request with a migration, because Vercel starts to
put `main` live at once. The version that is live must still work with the new tables,
so take something away in two steps: first the code that uses it, then the column.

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

## What protects the order

Every production build on Vercel first runs `check-live.ts` in this folder:
`buildCommand` in `apps/web/vercel.json` starts it. It asks the database what the app
asks when it starts, with the app's own login, and only reads. When a migration that
the code needs is missing, the build fails and its log names the migration. The
version that is live stays live, and the journal, saved rules and bot history go on.

After such a build:

1. Run the deploy step above, on the commit whose build failed.
2. In Vercel, open the deployment that failed and choose Redeploy.

- A build also fails when the database does not answer: then nobody knows what it has.
- A migration in `CAN_WAIT` does not stop a build. The app runs without it, so run the
  deploy step for it yourself.
- A preview is not checked. It has no database.
- The check guards the web app only. For the bot, run the deploy step before you
  update its server.
- Going back to an older version on Vercel builds nothing, so nothing is checked. An
  older version works with newer tables if you take things away in two steps.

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

Do this in a quiet minute. Until step 5 nothing changes for the app.

1. Run the deploy step above with today's connection string.
2. In Neon, open the SQL editor of the database `ktrader-journal`, signed in as the
   role that the app uses today. Paste all of `logins.sql` and run it. Today's login
   goes on working.
3. Give each login a password of its own. Make one with
   `echo "Kt1-$(openssl rand -hex 24)"` and run, in the same editor:

   ```sql
   ALTER ROLE ktrader_migrator WITH LOGIN PASSWORD '<the first password>';
   ALTER ROLE ktrader_runtime WITH LOGIN PASSWORD '<the second password>';
   ```

   Make both logins this way and not with Neon's "Add role" button: a role from that
   button may do much more. Keep both passwords in your password manager.

4. The connection strings are today's one with another name and password in front of
   the `@`. The one of `ktrader_migrator` goes in your password manager and is what
   the deploy step asks for. It never goes into Vercel or onto the bot's server.
5. In Vercel, set `DATABASE_URL` to the string of `ktrader_runtime`. If Vercel does
   not let you change it because the Neon store set it, disconnect the store from
   the project and add `DATABASE_URL` yourself. That removes the settings with the
   old login and leaves the database alone. Then redeploy, and look at the Journal page.
6. For the bot, change `/ktrader/bot/DATABASE_URL` in Parameter Store to the same
   string, then `sudo ktrader-bot restart` on the server.
7. When both have worked for a day, reset the password of the old role in Neon, so
   that no old copy of its connection string works any more.

To go back, put the old connection string in `DATABASE_URL` again and redeploy.
It works until step 7.
