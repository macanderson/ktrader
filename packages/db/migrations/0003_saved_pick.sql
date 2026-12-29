-- What the card said about a contract, saved with each prediction, so that it can be
-- scored once the result is known. Rows from before stay without a pick.
--
-- The columns are empty, so adding them takes a moment. NOT VALID: only new rows are
-- looked at here. 0004 looks at the old ones.
ALTER TABLE "ktrader"."predictions" ADD COLUMN "pick_buy_up_to" integer;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD COLUMN "pick_sell_from" integer;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD COLUMN "pick_finish" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD COLUMN "pick_side" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD COLUMN "pick_confidence" text;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_pick_finish" CHECK ("ktrader"."predictions"."pick_finish" in ('yes', 'no')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_pick_side" CHECK ("ktrader"."predictions"."pick_side" in ('yes', 'no')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_pick_confidence" CHECK ("ktrader"."predictions"."pick_confidence" in ('against', 'unproven', 'unknown', 'margin', 'backed')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_pick_buy_up_to" CHECK ("ktrader"."predictions"."pick_buy_up_to" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_pick_sell_from" CHECK ("ktrader"."predictions"."pick_sell_from" between 0 and 10000) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" ADD CONSTRAINT "predictions_pick_whole" CHECK (num_nulls("ktrader"."predictions"."pick_finish", "ktrader"."predictions"."pick_side", "ktrader"."predictions"."pick_confidence") = 0 or num_nonnulls("ktrader"."predictions"."pick_finish", "ktrader"."predictions"."pick_side", "ktrader"."predictions"."pick_confidence", "ktrader"."predictions"."pick_buy_up_to", "ktrader"."predictions"."pick_sell_from") = 0) NOT VALID;
