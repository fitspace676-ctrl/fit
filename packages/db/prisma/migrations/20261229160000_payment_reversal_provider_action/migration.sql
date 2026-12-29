-- Bank of Georgia accepts a refund first and settles it later; this is its id for it.
ALTER TABLE "payment_reversals" ADD COLUMN "providerActionId" TEXT;
