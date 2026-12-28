-- Looks at the rows from before 0001. The app can go on writing while this reads.
-- When it fails it names the rule. Nothing is lost then: new rows are checked
-- already, and it can be run again when the old row has been put right.
ALTER TABLE "ktrader"."bot_equity" VALIDATE CONSTRAINT "bot_equity_user_id_run_id_bot_runs_user_id_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" VALIDATE CONSTRAINT "bot_fills_user_id_run_id_bot_runs_user_id_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_user_id_run_id_bot_runs_user_id_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" VALIDATE CONSTRAINT "bot_runs_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "ktrader"."api_credentials" VALIDATE CONSTRAINT "api_credentials_exchange";
--> statement-breakpoint
ALTER TABLE "ktrader"."api_credentials" VALIDATE CONSTRAINT "api_credentials_permission";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" VALIDATE CONSTRAINT "bot_fills_book";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" VALIDATE CONSTRAINT "bot_fills_price";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_fills" VALIDATE CONSTRAINT "bot_fills_qty";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_book";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_tif";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_status";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_price";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_avg_price";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_qty";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_orders" VALIDATE CONSTRAINT "bot_orders_filled_qty";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" VALIDATE CONSTRAINT "bot_runs_mode";
--> statement-breakpoint
ALTER TABLE "ktrader"."bot_runs" VALIDATE CONSTRAINT "bot_runs_stop_reason";
--> statement-breakpoint
ALTER TABLE "ktrader"."news_items" VALIDATE CONSTRAINT "news_items_impact";
--> statement-breakpoint
ALTER TABLE "ktrader"."news_items" VALIDATE CONSTRAINT "news_items_topics";
--> statement-breakpoint
ALTER TABLE "ktrader"."outcomes" VALIDATE CONSTRAINT "outcomes_kind";
--> statement-breakpoint
ALTER TABLE "ktrader"."outcomes" VALIDATE CONSTRAINT "outcomes_result";
--> statement-breakpoint
ALTER TABLE "ktrader"."outcomes" VALIDATE CONSTRAINT "outcomes_volume";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_verdict";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_side";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_kind";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_index_source";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_price";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_max_price";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_bid";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_ask";
--> statement-breakpoint
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_contracts";
--> statement-breakpoint
ALTER TABLE "ktrader"."tier_results" VALIDATE CONSTRAINT "tier_results_tier";
--> statement-breakpoint
ALTER TABLE "ktrader"."trials" VALIDATE CONSTRAINT "trials_verdict";
--> statement-breakpoint
ALTER TABLE "ktrader"."users" VALIDATE CONSTRAINT "users_role";
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" VALIDATE CONSTRAINT "whale_orders_taker";
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" VALIDATE CONSTRAINT "whale_orders_tier";
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" VALIDATE CONSTRAINT "whale_orders_direction";
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" VALIDATE CONSTRAINT "whale_orders_avg_price";
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" VALIDATE CONSTRAINT "whale_orders_worst_price";
--> statement-breakpoint
ALTER TABLE "ktrader"."whale_orders" VALIDATE CONSTRAINT "whale_orders_qty";