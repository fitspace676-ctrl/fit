-- A booked personal session that staff cancel leaves nothing to pay for. Its invoice
-- keeps its number and is closed as CANCELLED instead of staying owed.
--
-- Postgres forbids USING a freshly added enum value in the transaction that adds it,
-- so the rows are closed by the next migration.
ALTER TYPE "InvoiceStatus" ADD VALUE 'CANCELLED';
