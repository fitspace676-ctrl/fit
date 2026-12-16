-- Who marked a personal training visit (came / did not come), and when.
ALTER TABLE "service_sessions" ADD COLUMN "confirmedById" TEXT, ADD COLUMN "confirmedAt" TIMESTAMP(3);
ALTER TABLE "service_sessions" ADD CONSTRAINT "service_sessions_confirmedById_fkey" FOREIGN KEY ("confirmedById") REFERENCES "gym_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
