-- Gap analysis v5 (2026-11-13). Additive only: no column is dropped or rewritten.
--   * PurchaseRequest.department: department at the time of the request (reports stay put
--     when a user changes department). Backfilled from the requester's current department.
--   * PurchaseRequest.withdrawn_at: faculty withdrew the request.
--   * WorkOrder cancel (HOD) / decline (vendor) before any goods passed the gate.
--   * Shipment bill sent back by the accountant.
--   * MonthlyReportSend: per-recipient send log (Send now + history, retry only failed ones).
--   * ReminderLog: "sent once" markers for approval / review / bill / RFQ reminders.
--   * SubscriptionRenewal: renewal history for the monthly report. Backfilled with the last
--     known renewal of each subscription.
BEGIN;

ALTER TABLE "PurchaseRequest" ADD COLUMN "department" TEXT,
ADD COLUMN "withdrawn_at" TIMESTAMP(3);

UPDATE "PurchaseRequest" pr
SET "department" = u."department"
FROM "User" u
WHERE u."user_id" = pr."requested_by" AND pr."department" IS NULL;

ALTER TABLE "Shipment" ADD COLUMN "bill_return_reason" TEXT,
ADD COLUMN "bill_returned_at" TIMESTAMP(3);

ALTER TABLE "WorkOrder" ADD COLUMN "cancel_reason" TEXT,
ADD COLUMN "cancelled_at" TIMESTAMP(3),
ADD COLUMN "cancelled_by" TEXT;

CREATE TABLE "MonthlyReportSend" (
    "send_id" SERIAL NOT NULL,
    "month" TEXT NOT NULL,
    "department" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL,
    "user_id" INTEGER,
    "trigger" TEXT NOT NULL DEFAULT 'auto',
    "sent_by" INTEGER,
    "ok" BOOLEAN NOT NULL,
    "error" TEXT,
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MonthlyReportSend_pkey" PRIMARY KEY ("send_id")
);

CREATE TABLE "ReminderLog" (
    "reminder_id" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReminderLog_pkey" PRIMARY KEY ("reminder_id")
);

CREATE TABLE "SubscriptionRenewal" (
    "renewal_id" SERIAL NOT NULL,
    "subscription_id" INTEGER NOT NULL,
    "renewed_on" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cost" DECIMAL(65,30),
    "expiry_before" TIMESTAMP(3),
    "expiry_after" TIMESTAMP(3) NOT NULL,
    "auto" BOOLEAN NOT NULL DEFAULT false,
    "created_by" INTEGER,

    CONSTRAINT "SubscriptionRenewal_pkey" PRIMARY KEY ("renewal_id")
);

CREATE INDEX "MonthlyReportSend_month_department_idx" ON "MonthlyReportSend"("month", "department");
CREATE UNIQUE INDEX "ReminderLog_kind_ref_key" ON "ReminderLog"("kind", "ref");
CREATE INDEX "SubscriptionRenewal_renewed_on_idx" ON "SubscriptionRenewal"("renewed_on");
CREATE INDEX "PurchaseRequest_department_idx" ON "PurchaseRequest"("department");

ALTER TABLE "SubscriptionRenewal" ADD CONSTRAINT "SubscriptionRenewal_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "Subscription"("subscription_id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "SubscriptionRenewal" ("subscription_id", "renewed_on", "cost", "expiry_after", "auto")
SELECT "subscription_id", "renewed_at", "cost", "expiry_date", "auto_renew"
FROM "Subscription"
WHERE "renewed_at" IS NOT NULL;

COMMIT;
