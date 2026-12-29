-- What may never change, and what each role may do.

-- Rows that are only ever added to.
CREATE FUNCTION "ktrader"."refuse_change"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
	RAISE EXCEPTION 'ktrader.% is only ever added to', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER "only_added_to" BEFORE UPDATE OR DELETE ON "ktrader"."signals" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."signals" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "only_added_to" BEFORE UPDATE OR DELETE ON "ktrader"."consents" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."consents" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "only_added_to" BEFORE UPDATE OR DELETE ON "ktrader"."audit_log" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."audit_log" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "only_added_to" BEFORE UPDATE OR DELETE ON "ktrader"."bot_signal_log" FOR EACH ROW EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint
CREATE TRIGGER "never_emptied" BEFORE TRUNCATE ON "ktrader"."bot_signal_log" FOR EACH STATEMENT EXECUTE FUNCTION "ktrader"."refuse_change"();
--> statement-breakpoint

-- A published price can be taken off sale, once. Nothing else about it changes.
CREATE FUNCTION "ktrader"."guard_price"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
	IF OLD.published_ts IS NOT NULL THEN
		IF TG_OP = 'DELETE'
			OR to_jsonb(NEW) - 'retired_ts' IS DISTINCT FROM to_jsonb(OLD) - 'retired_ts'
			OR (OLD.retired_ts IS NOT NULL AND NEW.retired_ts IS DISTINCT FROM OLD.retired_ts)
		THEN
			RAISE EXCEPTION 'price % is published and cannot change', OLD.id USING ERRCODE = 'restrict_violation';
		END IF;
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "published_is_final" BEFORE UPDATE OR DELETE ON "ktrader"."prices" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_price"();
--> statement-breakpoint

-- A final statement gets its invoice and is then charged. Nothing else about it changes.
CREATE FUNCTION "ktrader"."guard_statement"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
	IF OLD.state IN ('final', 'charged') THEN
		IF TG_OP = 'DELETE'
			OR to_jsonb(NEW) - 'state' - 'provider_invoice_id' IS DISTINCT FROM to_jsonb(OLD) - 'state' - 'provider_invoice_id'
			OR (NEW.state <> OLD.state AND NOT (OLD.state = 'final' AND NEW.state = 'charged'))
			OR (OLD.provider_invoice_id IS NOT NULL AND NEW.provider_invoice_id IS DISTINCT FROM OLD.provider_invoice_id)
		THEN
			RAISE EXCEPTION 'statement % is final and cannot change', OLD.id USING ERRCODE = 'restrict_violation';
		END IF;
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "final_is_final" BEFORE UPDATE OR DELETE ON "ktrader"."profit_statements" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_statement"();
--> statement-breakpoint

-- The same for what a final statement is made of. The lock on the statement
-- makes a row that is being added wait for one that is being made final.
CREATE FUNCTION "ktrader"."guard_statement_row"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
	statement_state text;
BEGIN
	IF TG_OP <> 'INSERT' THEN
		SELECT s.state INTO statement_state FROM ktrader.profit_statements s
		WHERE s.account_id = OLD.account_id AND s.id = OLD.statement_id FOR SHARE;
		IF statement_state IN ('final', 'charged') THEN
			RAISE EXCEPTION 'statement % is final and cannot change', OLD.statement_id USING ERRCODE = 'restrict_violation';
		END IF;
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	SELECT s.state INTO statement_state FROM ktrader.profit_statements s
	WHERE s.account_id = NEW.account_id AND s.id = NEW.statement_id FOR SHARE;
	IF statement_state IN ('final', 'charged') THEN
		RAISE EXCEPTION 'statement % is final and cannot change', NEW.statement_id USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "final_is_final" BEFORE INSERT OR UPDATE OR DELETE ON "ktrader"."statement_parts" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_statement_row"();
--> statement-breakpoint
CREATE TRIGGER "final_is_final" BEFORE INSERT OR UPDATE OR DELETE ON "ktrader"."statement_trades" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_statement_row"();
--> statement-breakpoint
CREATE TRIGGER "final_is_final" BEFORE INSERT OR UPDATE OR DELETE ON "ktrader"."statement_adjustments" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_statement_row"();
--> statement-breakpoint

-- What a customer's work may do. The policies say with which rows.
GRANT SELECT, INSERT, UPDATE, DELETE ON
	"ktrader"."settings", "ktrader"."saved_rules"
TO "ktrader_app";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON
	"ktrader"."bot_runs", "ktrader"."bot_orders", "ktrader"."api_credentials",
	"ktrader"."bots", "ktrader"."bot_state", "ktrader"."bot_status", "ktrader"."bot_control"
TO "ktrader_app";
--> statement-breakpoint
GRANT SELECT, INSERT ON
	"ktrader"."trials", "ktrader"."bot_fills", "ktrader"."bot_equity", "ktrader"."alerts",
	"ktrader"."consents", "ktrader"."audit_log", "ktrader"."bot_signal_log"
TO "ktrader_app";
--> statement-breakpoint
GRANT SELECT ON
	"ktrader"."accounts", "ktrader"."members", "ktrader"."users",
	"ktrader"."products", "ktrader"."product_grants", "ktrader"."prices",
	"ktrader"."subscriptions", "ktrader"."subscription_items", "ktrader"."access_grants",
	"ktrader"."contract_type_state",
	"ktrader"."signals", "ktrader"."signal_results",
	"ktrader"."profit_groups", "ktrader"."profit_statements", "ktrader"."statement_parts",
	"ktrader"."statement_trades", "ktrader"."statement_adjustments"
TO "ktrader_app";
--> statement-breakpoint
GRANT UPDATE ("name") ON "ktrader"."accounts" TO "ktrader_app";
--> statement-breakpoint
-- Not who opened it, nor which document says so.
GRANT SELECT ("gate", "open") ON "ktrader"."launch_gates" TO "ktrader_app";
--> statement-breakpoint
-- An encrypted key goes in and does not come out again.
GRANT INSERT, UPDATE ON "ktrader"."trading_connections" TO "ktrader_app";
--> statement-breakpoint
GRANT SELECT ("account_id", "id", "exchange", "subaccount", "key_name", "scopes", "checked_ts", "state") ON "ktrader"."trading_connections" TO "ktrader_app";
--> statement-breakpoint

-- What an operator may do.
GRANT SELECT, INSERT, UPDATE, DELETE ON
	"ktrader"."settings", "ktrader"."saved_rules", "ktrader"."trials", "ktrader"."alerts", "ktrader"."api_credentials",
	"ktrader"."bot_runs",
	"ktrader"."accounts", "ktrader"."users", "ktrader"."members",
	"ktrader"."products", "ktrader"."product_grants", "ktrader"."prices",
	"ktrader"."subscriptions", "ktrader"."subscription_items", "ktrader"."access_grants", "ktrader"."billing_events",
	"ktrader"."source_rights", "ktrader"."launch_gates", "ktrader"."contract_type_state",
	"ktrader"."trading_connections", "ktrader"."bots", "ktrader"."bot_state", "ktrader"."bot_status", "ktrader"."bot_control",
	"ktrader"."profit_groups", "ktrader"."profit_statements", "ktrader"."statement_parts",
	"ktrader"."statement_trades", "ktrader"."statement_adjustments"
TO "ktrader_operator";
--> statement-breakpoint
-- What was traded stays, and so does its run: a run that has any of these cannot go.
GRANT SELECT, INSERT, UPDATE ON
	"ktrader"."bot_orders", "ktrader"."bot_fills", "ktrader"."bot_equity"
TO "ktrader_operator";
--> statement-breakpoint
GRANT SELECT, INSERT ON
	"ktrader"."consents", "ktrader"."audit_log", "ktrader"."bot_signal_log",
	"ktrader"."signals", "ktrader"."signal_results"
TO "ktrader_operator";
--> statement-breakpoint

-- The owner of a table is not bound by its policies unless they are forced.
-- (A superuser and a login with BYPASSRLS never are.)
DO $$
DECLARE
	name text;
BEGIN
	FOR name IN
		SELECT c.table_name
		FROM information_schema.columns c
		JOIN information_schema.tables t USING (table_schema, table_name)
		WHERE c.table_schema = 'ktrader' AND t.table_type = 'BASE TABLE'
			AND (c.column_name = 'account_id' OR (c.table_name IN ('accounts', 'users') AND c.column_name = 'id'))
	LOOP
		EXECUTE format('ALTER TABLE ktrader.%I FORCE ROW LEVEL SECURITY', name);
	END LOOP;
END $$;
--> statement-breakpoint

-- What a login may do without taking a role. The app signs in as the owner of the
-- tables or as ktrader_runtime. The owner is whoever runs this, and ktrader_migrator
-- once scripts/logins.sql has run. So all of them are named. Never PUBLIC: that would
-- be the role for customers too.
--
-- The version from before there were accounts knows one account, named owner, and one
-- person of the same name. That is what is left to it in the tables it has, until the
-- app takes a role for this work too.
DO $$
DECLARE
	name text;
	logins text := (
		SELECT string_agg(DISTINCT quote_ident(login), ', ')
		FROM unnest(ARRAY[current_user::text, 'ktrader_migrator', 'ktrader_runtime']) AS login
	);
BEGIN
	FOREACH name IN ARRAY ARRAY[
		'settings', 'saved_rules', 'trials', 'alerts', 'api_credentials',
		'bot_runs', 'bot_orders', 'bot_fills', 'bot_equity'
	] LOOP
		EXECUTE format('CREATE POLICY "before_accounts" ON ktrader.%I TO %s USING (account_id = ''owner'') WITH CHECK (account_id = ''owner'')', name, logins);
	END LOOP;
	EXECUTE format('CREATE POLICY "before_accounts" ON ktrader.users TO %s USING (id = ''owner'') WITH CHECK (id = ''owner'')', logins);
END $$;
--> statement-breakpoint
-- Signals belong to nobody. The engine writes them down like the journal.
CREATE POLICY "engine" ON "ktrader"."signals" TO "ktrader_runtime" USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "engine" ON "ktrader"."signal_results" TO "ktrader_runtime" USING (true) WITH CHECK (true);
--> statement-breakpoint
-- The same as scripts/logins.sql gives it, for when that file has not run yet.
GRANT SELECT, INSERT, UPDATE, DELETE ON
	"ktrader"."settings", "ktrader"."saved_rules", "ktrader"."trials", "ktrader"."alerts", "ktrader"."api_credentials",
	"ktrader"."bot_runs", "ktrader"."bot_orders", "ktrader"."bot_fills", "ktrader"."bot_equity", "ktrader"."users",
	"ktrader"."signals", "ktrader"."signal_results"
TO "ktrader_runtime";
