-- Rollback for y_order_documents_foundation. NOT run by Prisma: run by hand, only with the
-- owner's authorization, then: npx prisma migrate resolve --rolled-back y_order_documents_foundation
-- Loses only Stage 1 data (order snapshots and payment events). Orders, items, money and statuses
-- are untouched, and the application keeps working: it falls back when these tables are missing.
BEGIN;
DROP TABLE IF EXISTS "OrderPaymentEvent";
DROP TABLE IF EXISTS "OrderSnapshot";
DROP TYPE IF EXISTS "PaymentEvidence";
DROP TYPE IF EXISTS "PaymentEventKind";
DROP TYPE IF EXISTS "SnapshotSource";
COMMIT;
