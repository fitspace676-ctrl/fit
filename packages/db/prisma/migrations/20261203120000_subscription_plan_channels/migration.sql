-- Per-channel visibility for membership plans: the mobile app, the member
-- portal and the POS each list only the plans marked for them. Expand only:
-- three new columns defaulting to true, so every existing plan stays visible
-- everywhere it was.

-- AlterTable
ALTER TABLE "subscription_plans"
  ADD COLUMN "visibleMobile" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "visibleMember" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "visiblePos" BOOLEAN NOT NULL DEFAULT true;
