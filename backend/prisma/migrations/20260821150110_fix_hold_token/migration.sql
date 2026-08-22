-- DropIndex
DROP INDEX "EventSeat_eventId_seatId_key";

-- DropIndex
DROP INDEX "EventSeat_holdToken_key";

-- CreateIndex
CREATE INDEX "EventSeat_holdToken_idx" ON "EventSeat"("holdToken");
