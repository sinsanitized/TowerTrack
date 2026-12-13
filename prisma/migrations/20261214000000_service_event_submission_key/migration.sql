ALTER TABLE "ServiceEvent" ADD COLUMN "submissionId" TEXT;
CREATE UNIQUE INDEX "ServiceEvent_submission_key" ON "ServiceEvent"("coolingTowerSystemId", "recordedById", "submissionId");
