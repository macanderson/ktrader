-- The two roles that customers' rows are read with. Nobody can sign in as one:
-- the app signs in as the owner of the tables and takes a role for one
-- transaction (src/tenancy.ts). Neither of them can get around a policy.
--
-- Roles belong to the whole server, so they may be there already.
DO $$ BEGIN
	IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'ktrader_app') THEN
		CREATE ROLE "ktrader_app" NOLOGIN;
	END IF;
	IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'ktrader_operator') THEN
		CREATE ROLE "ktrader_operator" NOLOGIN;
	END IF;
END $$;
--> statement-breakpoint
-- Without this the app may not take them. It gets what they may do only while it
-- has taken one: otherwise the policy for operators would hold for the app at all
-- times. Before Postgres 16 there is no way to say so.
DO $$ BEGIN
	IF current_setting('server_version_num')::int >= 160000 THEN
		EXECUTE 'GRANT "ktrader_app", "ktrader_operator" TO CURRENT_USER WITH INHERIT FALSE, SET TRUE';
	ELSE
		GRANT "ktrader_app", "ktrader_operator" TO CURRENT_USER;
	END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA "ktrader" TO "ktrader_app", "ktrader_operator";
