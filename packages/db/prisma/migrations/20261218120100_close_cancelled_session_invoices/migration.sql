-- Close the unpaid invoices of personal sessions that were cancelled before
-- cancelling did it. Paid and refunded ones are left as they are.
UPDATE "invoices" AS i
SET "status" = 'CANCELLED'
FROM "service_sessions" AS s
WHERE s."invoiceId" = i."id"
  AND s."status" = 'CANCELLED'
  AND i."status" = 'PENDING';
