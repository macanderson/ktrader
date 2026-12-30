-- Reads the old rows once, without holding up the app.
ALTER TABLE "ktrader"."predictions" VALIDATE CONSTRAINT "predictions_verdict";
