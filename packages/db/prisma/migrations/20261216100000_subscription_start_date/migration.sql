-- A membership can be bought today and start on a later day, also while the member
-- still holds the same plan. `scheduledFor` is that chosen start, null for one that
-- began when it was bought.
ALTER TABLE "subscriptions" ADD COLUMN "scheduledFor" TIMESTAMP(3);

-- One live subscription per member per plan per chosen start. Two sales "from now"
-- still collide (both are null), and so does the same scheduled sale sent twice;
-- that periods of one plan never overlap is checked when the sale is made.
DROP INDEX "subscriptions_gymId_memberId_planId_live_key";

CREATE UNIQUE INDEX "subscriptions_gymId_memberId_planId_live_key"
    ON "subscriptions"("gymId", "memberId", "planId", (COALESCE("scheduledFor", TIMESTAMP '1970-01-01 00:00:00')))
    WHERE "status" IN ('ACTIVE', 'PAST_DUE', 'FROZEN', 'TRIAL');
