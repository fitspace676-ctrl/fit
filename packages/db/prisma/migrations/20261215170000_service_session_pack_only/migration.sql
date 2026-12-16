-- A slot is opened either for individual sessions (anyone, at the service price) or
-- for pack holders only. What is already open stays individual; what was booked on a
-- pack was a pack session.
ALTER TABLE "service_sessions" ADD COLUMN "packOnly" BOOLEAN NOT NULL DEFAULT false;
UPDATE "service_sessions" SET "packOnly" = true WHERE "creditPackId" IS NOT NULL;
