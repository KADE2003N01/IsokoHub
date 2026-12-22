-- Order documents, Stage 1 (docs/implementation/order-documents-stage1-plan.md).
-- ADDITIVE ONLY: two new tables and three new enums. No existing table, column or row is changed.
-- Rollback: down.sql in this folder (loses only snapshots and payment events).

-- CreateEnum
CREATE TYPE "SnapshotSource" AS ENUM ('CHECKOUT', 'BACKFILL');

-- CreateEnum
CREATE TYPE "PaymentEventKind" AS ENUM ('PAID', 'REFUNDED');

-- CreateEnum
CREATE TYPE "PaymentEvidence" AS ENUM ('SIMULATED', 'RECORDED_BY_SHOP', 'PROVIDER_CONFIRMED');

-- CreateTable
CREATE TABLE "OrderSnapshot" (
    "order_id" INTEGER NOT NULL,
    "source" "SnapshotSource" NOT NULL,
    "captured_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "schema_version" INTEGER NOT NULL DEFAULT 1,
    "shop_name" TEXT NOT NULL,
    "business_code" TEXT NOT NULL,
    "shop_location" TEXT NOT NULL,
    "shop_phone" TEXT NOT NULL,
    "lines" JSONB NOT NULL,

    CONSTRAINT "OrderSnapshot_pkey" PRIMARY KEY ("order_id")
);

-- CreateTable
CREATE TABLE "OrderPaymentEvent" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "kind" "PaymentEventKind" NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "amount" INTEGER NOT NULL,
    "evidence" "PaymentEvidence" NOT NULL,
    "actor_role" "Role",
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderPaymentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OrderPaymentEvent_order_id_occurred_at_idx" ON "OrderPaymentEvent"("order_id", "occurred_at");

-- AddForeignKey
ALTER TABLE "OrderSnapshot" ADD CONSTRAINT "OrderSnapshot_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderPaymentEvent" ADD CONSTRAINT "OrderPaymentEvent_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

