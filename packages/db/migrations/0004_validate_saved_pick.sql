-- Reads the old rows once, without holding up the app.
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_pick_finish";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_pick_side";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_pick_confidence";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_pick_buy_up_to";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_pick_sell_from";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_pick_whole";
