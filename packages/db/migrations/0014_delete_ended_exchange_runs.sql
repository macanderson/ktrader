-- The owner's decision of 31 December 2026 ("Run data" in AGENTS.md): a run on an exchange, with
-- real money or on the demo exchange, can be deleted whole as well, once it has ended. Kalshi keeps
-- its own record of every order. One that has no end yet stays: it may still be trading.
-- 0012 refused every run that was not on paper. Everything else of 0012 stays as it is: a run goes
-- whole or not at all, by a row in deleted_runs, and what was deleted stays deleted.
CREATE OR REPLACE FUNCTION "ktrader"."begin_run_delete"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
	run record;
BEGIN
	-- Waits for a bot that is writing rows of this run, and makes the next one wait.
	PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id || ' ' || NEW.run_id, 0));
	SELECT r.mode, r.account_id, r.started_ts, r.ended_ts INTO run FROM ktrader.bot_runs r
	WHERE r.user_id = NEW.user_id AND r.id = NEW.run_id FOR UPDATE;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'there is no run %', NEW.run_id USING ERRCODE = 'restrict_violation';
	END IF;
	IF run.mode <> 'paper' AND run.ended_ts IS NULL THEN
		RAISE EXCEPTION 'run % is on an exchange and has not ended, so it cannot be deleted yet', NEW.run_id USING ERRCODE = 'restrict_violation';
	END IF;
	NEW.account_id := run.account_id;
	NEW.started_ts := run.started_ts;
	NEW.ended_ts := run.ended_ts;
	NEW.deleted_ts := now();
	RETURN NEW;
END $$;
