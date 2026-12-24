-- The days the current freeze took from the period's allowance, so an early resume
-- can give the unspent days back. Existing freezes keep 0: nothing is returned for
-- them, which is what happened before this column existed.
ALTER TABLE "subscriptions" ADD COLUMN "freezeDaysCharged" INTEGER NOT NULL DEFAULT 0;
