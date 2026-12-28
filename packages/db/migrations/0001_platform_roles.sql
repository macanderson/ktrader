-- The two roles that customers' rows are read with. Nobody can sign in as one: the
-- app signs in with a login of its own and takes a role for one transaction
-- (src/tenancy.ts). Neither of them can get around a policy.
--
-- Roles belong to the whole server, so they may be there already. The login of the
-- app, ktrader_runtime, is made here only so that it can be named below. It cannot
-- sign in until somebody lets it.
DO $$
DECLARE
	name text;
BEGIN
	FOREACH name IN ARRAY ARRAY['ktrader_app', 'ktrader_operator', 'ktrader_runtime'] LOOP
		IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = name) THEN
			EXECUTE format('CREATE ROLE %I NOLOGIN', name);
		END IF;
	END LOOP;
END $$;
--> statement-breakpoint
-- The app gets what the two may do only while it has taken one. Otherwise the policy
-- for operators would hold for it at all times. Saying so takes Postgres 16: an older
-- one stops here and changes nothing.
GRANT "ktrader_app", "ktrader_operator" TO CURRENT_USER, "ktrader_runtime" WITH INHERIT FALSE, SET TRUE;
--> statement-breakpoint
GRANT USAGE ON SCHEMA "ktrader" TO "ktrader_app", "ktrader_operator", "ktrader_runtime";
