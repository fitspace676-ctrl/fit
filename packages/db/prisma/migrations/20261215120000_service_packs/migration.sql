-- AlterEnum
ALTER TYPE "ServiceSessionStatus" ADD VALUE 'NO_SHOW';

-- AlterTable
ALTER TABLE "service_sessions" ADD COLUMN     "creditPackId" TEXT;

-- AlterTable
ALTER TABLE "package_plans" ADD COLUMN     "serviceId" TEXT;

-- AlterTable
ALTER TABLE "credit_packs" ADD COLUMN     "serviceId" TEXT;

-- CreateIndex
CREATE INDEX "service_sessions_creditPackId_status_idx" ON "service_sessions"("creditPackId", "status");

-- CreateIndex
CREATE INDEX "package_plans_serviceId_idx" ON "package_plans"("serviceId");

-- CreateIndex
CREATE INDEX "credit_packs_serviceId_idx" ON "credit_packs"("serviceId");

-- AddForeignKey
ALTER TABLE "service_sessions" ADD CONSTRAINT "service_sessions_creditPackId_fkey" FOREIGN KEY ("creditPackId") REFERENCES "credit_packs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_plans" ADD CONSTRAINT "package_plans_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_packs" ADD CONSTRAINT "credit_packs_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

