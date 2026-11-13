-- Order cycle v4 (2026-11-11)
--   * HOD can cancel the remaining qty of a work order      → PurchaseRequestItem.qty_cancelled
--   * Late-order reminders / overdue flag / deadline extension → WorkOrder.last_reminder, overdue_notified_at, original_deadline
--   * Partial payments                                       → Payment (one row per instalment)
--   * Monthly reports (emailed once per month)                → MonthlyReport

-- AlterTable
ALTER TABLE "PurchaseRequestItem" ADD COLUMN     "qty_cancelled" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "WorkOrder" ADD COLUMN     "last_reminder" INTEGER,
ADD COLUMN     "original_deadline" TIMESTAMP(3),
ADD COLUMN     "overdue_notified_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "Payment" (
    "payment_id" SERIAL NOT NULL,
    "shipment_id" INTEGER NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "paid_on" TIMESTAMP(3) NOT NULL,
    "mode" TEXT NOT NULL,
    "ref" TEXT,
    "paid_by" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("payment_id")
);

-- CreateTable
CREATE TABLE "MonthlyReport" (
    "report_id" SERIAL NOT NULL,
    "month" TEXT NOT NULL,
    "department" TEXT NOT NULL DEFAULT '',
    "generated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "emailed_at" TIMESTAMP(3),

    CONSTRAINT "MonthlyReport_pkey" PRIMARY KEY ("report_id")
);

-- CreateIndex
CREATE INDEX "Payment_shipment_id_idx" ON "Payment"("shipment_id");

-- CreateIndex
CREATE INDEX "Payment_paid_on_idx" ON "Payment"("paid_on");

-- CreateIndex
CREATE UNIQUE INDEX "MonthlyReport_month_department_key" ON "MonthlyReport"("month", "department");

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "Shipment"("shipment_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_paid_by_fkey" FOREIGN KEY ("paid_by") REFERENCES "User"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Data conversion ─────────────────────────────────────────
-- Every bill already marked paid becomes one full payment, so paid totals stay correct.
INSERT INTO "Payment" ("shipment_id", "amount", "paid_on", "mode", "ref", "paid_by")
SELECT s."shipment_id",
       COALESCE(s."billable_amount", s."invoice_amount"),
       COALESCE(s."payment_date", s."updated_at"),
       COALESCE(s."payment_mode", 'Other'),
       s."payment_ref",
       COALESCE(s."paid_by", s."bill_approved_by", s."reviewed_by")
FROM "Shipment" s
WHERE s."status" = 'paid'
  AND COALESCE(s."paid_by", s."bill_approved_by", s."reviewed_by") IS NOT NULL;

-- Work orders that are already overdue count as notified, so the first run after this
-- migration does not send a burst of alerts for old orders. They still show as overdue.
UPDATE "WorkOrder"
SET "overdue_notified_at" = CURRENT_TIMESTAMP, "last_reminder" = 1
WHERE "status" <> 'completed' AND "delivery_deadline" < CURRENT_TIMESTAMP;
