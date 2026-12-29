-- The two roles that customers' rows are read with. Nobody can sign in as one: the
-- app signs in with a login of its own and takes a role for one transaction
-- (src/tenancy.ts). Neither of them can get around a policy.
--
-- Roles belong to the whole server, so they may be there already. The two logins of
-- scripts/logins.sql are made here if that file has not run yet, as it makes them:
-- the next migrations name them. They cannot sign in until they get a password.
DO $$
DECLARE
	name text;
BEGIN
	FOREACH name IN ARRAY ARRAY['ktrader_app', 'ktrader_operator', 'ktrader_runtime', 'ktrader_migrator'] LOOP
		IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = name) THEN
			EXECUTE format('CREATE ROLE %I NOLOGIN', name)
				|| CASE name WHEN 'ktrader_migrator' THEN ' CREATEROLE' ELSE '' END;
		END IF;
	END LOOP;
END $$;
--> statement-breakpoint
-- A login gets what the two may do only while it has taken one. Otherwise the policy
-- for operators would hold for it at all times. Saying so takes Postgres 16: an older
-- one stops here and changes nothing.
GRANT "ktrader_app", "ktrader_operator" TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
--> statement-breakpoint
GRANT "ktrader_app", "ktrader_operator" TO "ktrader_runtime", "ktrader_migrator" WITH INHERIT FALSE, SET TRUE;
--> statement-breakpoint
GRANT USAGE ON SCHEMA "ktrader" TO "ktrader_app", "ktrader_operator", "ktrader_runtime";
