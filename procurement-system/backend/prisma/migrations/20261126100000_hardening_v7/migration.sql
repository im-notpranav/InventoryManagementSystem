-- AlterTable
ALTER TABLE "GateCheck" ADD COLUMN     "proof" TEXT;

-- AlterTable
ALTER TABLE "Shipment" ADD COLUMN     "gate_out_at" TIMESTAMP(3),
ADD COLUMN     "gate_out_by" INTEGER;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "failed_logins" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "locked_until" TIMESTAMP(3),
ADD COLUMN     "reset_expires_at" TIMESTAMP(3),
ADD COLUMN     "reset_token_hash" TEXT,
ADD COLUMN     "token_version" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "StockMovement" (
    "movement_id" SERIAL NOT NULL,
    "inventory_id" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "change" INTEGER NOT NULL,
    "qty_after" INTEGER NOT NULL,
    "reason" TEXT,
    "issued_to" TEXT,
    "ref" TEXT,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockMovement_pkey" PRIMARY KEY ("movement_id")
);

-- CreateIndex
CREATE INDEX "StockMovement_inventory_id_created_at_idx" ON "StockMovement"("inventory_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "User_reset_token_hash_key" ON "User"("reset_token_hash");

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_gate_out_by_fkey" FOREIGN KEY ("gate_out_by") REFERENCES "User"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_inventory_id_fkey" FOREIGN KEY ("inventory_id") REFERENCES "Inventory"("inventory_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "User"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill (C3): requests raised before the department snapshot existed take the
-- requester's department, so scoping by PurchaseRequest.department covers every row.
UPDATE "PurchaseRequest" pr
SET "department" = u."department"
FROM "User" u
WHERE pr."requested_by" = u."user_id" AND pr."department" IS NULL AND u."department" IS NOT NULL;

-- Backfill (gate log): deliveries that passed the gate before gate-out was recorded
-- are treated as having left, so the "still inside" list starts empty.
UPDATE "Shipment"
SET "gate_out_at" = "received_at"
WHERE "received_at" IS NOT NULL AND "gate_out_at" IS NULL;

-- CreateTable: sessions ended by logout (see utils/session.js)
CREATE TABLE "RevokedSession" (
    "sid" VARCHAR(64) NOT NULL,
    "user_id" INTEGER NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RevokedSession_pkey" PRIMARY KEY ("sid")
);

-- CreateIndex
CREATE INDEX "RevokedSession_expires_at_idx" ON "RevokedSession"("expires_at");
