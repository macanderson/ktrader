-- Makes the two logins of the database. README.md in this folder has every step.
--
--   ktrader_migrator  owns the tables. Only the deploy step signs in with it.
--   ktrader_runtime   reads and writes rows. The web app and the bot sign in with it.
--                     It cannot make, change or drop a table.
--
-- Run it once with the login that owns the tables today, after the deploy step has
-- run at least once. That login goes on working as before. Neither of the new ones
-- can sign in until it gets a password, which never belongs in this file.
-- Running it again changes nothing.
BEGIN;

DO $$ BEGIN
	IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'ktrader_migrator') THEN
		-- CREATEROLE: a migration may need a role of its own.
		CREATE ROLE ktrader_migrator NOLOGIN CREATEROLE;
	END IF;
	IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'ktrader_runtime') THEN
		CREATE ROLE ktrader_runtime NOLOGIN;
	END IF;
END $$;

-- Needed to hand the tables over, and it keeps today's login working afterwards.
GRANT ktrader_migrator TO CURRENT_USER;

DO $$ BEGIN
	EXECUTE format('GRANT CONNECT, CREATE ON DATABASE %I TO ktrader_migrator', current_database());
	EXECUTE format('GRANT CONNECT ON DATABASE %I TO ktrader_runtime', current_database());
	-- What everybody may do, the app may do too. Without this it could make temporary tables.
	EXECUTE format('REVOKE CREATE, TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- The tables, and whatever later migrations have added, get their new owner.
-- The schema `drizzle` can hold the log of another app too, so only ours moves.
ALTER SCHEMA ktrader OWNER TO ktrader_migrator;
GRANT USAGE, CREATE ON SCHEMA drizzle TO ktrader_migrator;
DO $$
DECLARE
	thing text;
BEGIN
	FOR thing IN
		SELECT c.oid::regclass::text FROM pg_catalog.pg_class c
		WHERE (c.relnamespace = 'ktrader'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm'))
			OR c.oid = 'drizzle.ktrader_migrations'::regclass
	LOOP
		EXECUTE format('ALTER TABLE %s OWNER TO ktrader_migrator', thing);
	END LOOP;
	FOR thing IN
		SELECT p.oid::regprocedure::text FROM pg_catalog.pg_proc p
		WHERE p.pronamespace = 'ktrader'::regnamespace
	LOOP
		EXECUTE format('ALTER ROUTINE %s OWNER TO ktrader_migrator', thing);
	END LOOP;
END $$;

-- Rows, and not tables. The log is only read, to see whether the tables are the right ones.
GRANT USAGE ON SCHEMA ktrader, drizzle TO ktrader_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ktrader TO ktrader_runtime;
GRANT SELECT ON drizzle.ktrader_migrations TO ktrader_runtime;

-- To let new rows use the space of removed ones: `freeSpace` in packages/db/src/journal-packed.ts.
-- Before Postgres 17 only the owner of a table can, and the space waits for autovacuum.
DO $$ BEGIN
	IF current_setting('server_version_num')::int >= 170000 THEN
		GRANT MAINTAIN ON ktrader.predictions, ktrader.tier_results, ktrader.whale_orders TO ktrader_runtime;
	END IF;
END $$;

-- The same for every table that a later migration makes.
ALTER DEFAULT PRIVILEGES FOR ROLE ktrader_migrator IN SCHEMA ktrader
	GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ktrader_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE ktrader_migrator IN SCHEMA ktrader
	GRANT USAGE, SELECT ON SEQUENCES TO ktrader_runtime;

COMMIT;
