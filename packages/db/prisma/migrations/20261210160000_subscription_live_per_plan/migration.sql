-- One live subscription per member per PLAN, not per gym.
--
-- A member may now hold several memberships at once — a day pass alongside a
-- monthly plan — but never two live copies of the same plan. The live set is
-- unchanged (ACTIVE / PAST_DUE / FROZEN / TRIAL) and mirrors
-- `LIVE_SUBSCRIPTION_STATUSES`. A subscription whose plan was deleted has a NULL
-- `planId`, which Postgres treats as distinct, so it never blocks a purchase.
DROP INDEX "subscriptions_gymId_memberId_live_key";

CREATE UNIQUE INDEX "subscriptions_gymId_memberId_planId_live_key"
    ON "subscriptions"("gymId", "memberId", "planId")
    WHERE "status" IN ('ACTIVE', 'PAST_DUE', 'FROZEN', 'TRIAL');
