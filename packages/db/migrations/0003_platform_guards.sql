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

-- A published version of a strategy never changes, and all versions of a
-- strategy have one publisher. The second needs a look at everybody's rows, so
-- this function runs with the rights of its owner. It only answers yes or no.
CREATE FUNCTION "ktrader"."guard_strategy"() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
	IF TG_OP <> 'INSERT' THEN
		IF OLD.state = 'published' AND (TG_OP = 'DELETE' OR NEW IS DISTINCT FROM OLD) THEN
			RAISE EXCEPTION 'version % of strategy % is published and cannot change', OLD.version, OLD.id USING ERRCODE = 'restrict_violation';
		END IF;
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	-- Two publishers who pick the same id at the same moment take turns.
	PERFORM pg_advisory_xact_lock(hashtextextended('ktrader.strategy:' || NEW.id, 0));
	IF EXISTS (
		SELECT FROM ktrader.strategy_packages p
		WHERE p.id = NEW.id AND p.account_id IS DISTINCT FROM NEW.account_id
	) THEN
		RAISE EXCEPTION 'the strategy id % is taken', NEW.id USING ERRCODE = 'unique_violation';
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "published_is_final" BEFORE INSERT OR UPDATE OR DELETE ON "ktrader"."strategy_packages" FOR EACH ROW EXECUTE FUNCTION "ktrader"."guard_strategy"();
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
	"ktrader"."settings", "ktrader"."saved_rules", "ktrader"."strategy_packages"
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
	"ktrader"."products", "ktrader"."product_grants", "ktrader"."prices", "ktrader"."strategy_names",
	"ktrader"."subscriptions", "ktrader"."subscription_items", "ktrader"."access_grants",
	"ktrader"."contract_type_state", "ktrader"."strategy_state",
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
	"ktrader"."bot_runs", "ktrader"."bot_orders", "ktrader"."bot_fills", "ktrader"."bot_equity",
	"ktrader"."accounts", "ktrader"."users", "ktrader"."members",
	"ktrader"."products", "ktrader"."product_grants", "ktrader"."prices", "ktrader"."strategy_packages",
	"ktrader"."subscriptions", "ktrader"."subscription_items", "ktrader"."access_grants", "ktrader"."billing_events",
	"ktrader"."source_rights", "ktrader"."launch_gates", "ktrader"."contract_type_state", "ktrader"."strategy_state",
	"ktrader"."trading_connections", "ktrader"."bots", "ktrader"."bot_state", "ktrader"."bot_status", "ktrader"."bot_control",
	"ktrader"."profit_groups", "ktrader"."profit_statements", "ktrader"."statement_parts",
	"ktrader"."statement_trades", "ktrader"."statement_adjustments"
TO "ktrader_operator";
--> statement-breakpoint
GRANT SELECT, INSERT ON
	"ktrader"."consents", "ktrader"."audit_log", "ktrader"."bot_signal_log",
	"ktrader"."signals", "ktrader"."signal_results"
TO "ktrader_operator";
--> statement-breakpoint
GRANT SELECT ON "ktrader"."strategy_names" TO "ktrader_operator";
--> statement-breakpoint

-- The owner of a table is not bound by its policies unless they are forced. The
-- version of the app from before there were accounts works as the owner, and all
-- it knows is the account named owner. So that is the one account left to it.
-- A login with BYPASSRLS, and a superuser, still sees everything.
DO $$
DECLARE
	name text;
	col text;
BEGIN
	FOR name, col IN
		SELECT c.table_name, c.column_name
		FROM information_schema.columns c
		JOIN information_schema.tables t USING (table_schema, table_name)
		WHERE c.table_schema = 'ktrader' AND t.table_type = 'BASE TABLE'
			AND (c.column_name = 'account_id' OR (c.table_name = 'accounts' AND c.column_name = 'id'))
	LOOP
		EXECUTE format('ALTER TABLE ktrader.%I FORCE ROW LEVEL SECURITY', name);
		EXECUTE format('CREATE POLICY "before_accounts" ON ktrader.%I TO CURRENT_USER USING (%I = ''owner'') WITH CHECK (%I = ''owner'')', name, col, col);
	END LOOP;
END $$;
