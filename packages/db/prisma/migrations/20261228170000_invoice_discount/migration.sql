-- What a sale took off the price, beside what was paid ("amount"). Existing invoices
-- keep 0: they were raised at the full price.
ALTER TABLE "invoices" ADD COLUMN "discountAmount" INTEGER NOT NULL DEFAULT 0;
