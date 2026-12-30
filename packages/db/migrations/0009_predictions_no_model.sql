-- A market of a coin that the price model has no numbers for waits for a reason of
-- its own, 'no_model'. The journal takes that word from now on.
--
-- NOT VALID: only new rows are looked at here, so the table is locked for a moment
-- and not for as long as it takes to read it. 0010 looks at the old rows. Each of
-- them passed the rule that this one replaces.
ALTER TABLE "ktrader"."predictions" DROP CONSTRAINT "predictions_verdict";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_verdict" CHECK ("ktrader"."predictions"."verdict" in ('trade', 'fair_price', 'unproven', 'no_quote', 'wide_spread', 'stale_data', 'no_model', 'just_opened', 'closing', 'news_window', 'no_room')) NOT VALID;
