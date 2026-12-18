-- The communication history on a member's page: one row per message the gym sent
-- one person on one channel.
CREATE TYPE "MessageChannel" AS ENUM ('SMS', 'EMAIL', 'PUSH', 'IN_APP');
CREATE TYPE "MessageKind" AS ENUM ('ACCOUNT', 'BOOKING', 'BILLING', 'SYSTEM', 'AUTOMATION', 'CAMPAIGN', 'DIRECT');
CREATE TYPE "MessageStatus" AS ENUM ('SENT', 'FAILED');

CREATE TABLE "message_logs" (
    "id" TEXT NOT NULL,
    "gymId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "channel" "MessageChannel" NOT NULL,
    "kind" "MessageKind" NOT NULL,
    "status" "MessageStatus" NOT NULL,
    "recipient" TEXT,
    "subject" TEXT,
    "body" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "message_logs_gymId_userId_createdAt_idx" ON "message_logs"("gymId", "userId", "createdAt");

ALTER TABLE "message_logs" ADD CONSTRAINT "message_logs_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "gyms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "message_logs" ADD CONSTRAINT "message_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- In-app notifications were always kept, so the history starts with them. Past
-- SMS, mail and push were never recorded and cannot be recovered.
INSERT INTO "message_logs" ("id", "gymId", "userId", "channel", "kind", "status", "subject", "body", "createdAt")
SELECT 'n_' || "id", "gymId", "userId", 'IN_APP', "category"::text::"MessageKind", 'SENT', "title", "body", "createdAt"
FROM "notifications";
