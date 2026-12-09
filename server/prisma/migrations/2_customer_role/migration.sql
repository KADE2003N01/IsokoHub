-- IsokoHub serves customers, not only students: rename the role and the order's buyer column.
-- Renames only: no row is deleted, every existing account and order keeps its data.

-- Role enum: STUDENT -> CUSTOMER (updates User.role and Order.cancelled_by in place)
ALTER TYPE "Role" RENAME VALUE 'STUDENT' TO 'CUSTOMER';

-- Order.student_id -> Order.customer_id, with its index and foreign key
ALTER TABLE "Order" RENAME COLUMN "student_id" TO "customer_id";
ALTER INDEX "Order_student_id_idx" RENAME TO "Order_customer_id_idx";
ALTER TABLE "Order" RENAME CONSTRAINT "Order_student_id_fkey" TO "Order_customer_id_fkey";
