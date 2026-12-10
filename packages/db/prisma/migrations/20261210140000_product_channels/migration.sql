-- Per-channel visibility for shop products: the mobile app, the member portal
-- and the POS each list only the products marked for them. Expand only: three
-- new columns defaulting to true, so every existing product stays listed
-- everywhere it was.

-- AlterTable
ALTER TABLE "products"
  ADD COLUMN "visibleMobile" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "visibleMember" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "visiblePos" BOOLEAN NOT NULL DEFAULT true;
