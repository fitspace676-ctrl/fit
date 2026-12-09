-- A gym's own payment methods (Settings -> Payment methods). Expand only: a new
-- table and a new nullable column on "payments". No existing payment is rewritten
-- and the "PaymentMethod" enum is unchanged - "payments"."method" keeps being
-- written from the chosen method's kind.

-- CreateTable
CREATE TABLE "gym_payment_methods" (
    "id" TEXT NOT NULL,
    "gymId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "PaymentMethod" NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gym_payment_methods_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "gym_payment_methods_gymId_name_key" ON "gym_payment_methods"("gymId", "name");

-- CreateIndex
CREATE INDEX "gym_payment_methods_gymId_sortOrder_idx" ON "gym_payment_methods"("gymId", "sortOrder");

-- AddForeignKey
ALTER TABLE "gym_payment_methods" ADD CONSTRAINT "gym_payment_methods_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "gyms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "payments" ADD COLUMN "gymPaymentMethodId" TEXT;

-- CreateIndex
CREATE INDEX "payments_gymPaymentMethodId_idx" ON "payments"("gymPaymentMethodId");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_gymPaymentMethodId_fkey" FOREIGN KEY ("gymPaymentMethodId") REFERENCES "gym_payment_methods"("id") ON DELETE SET NULL ON UPDATE CASCADE;
