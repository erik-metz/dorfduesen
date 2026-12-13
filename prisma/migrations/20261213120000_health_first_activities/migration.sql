-- Health-first activities: values of a session come from the Health workout when one exists.
ALTER TABLE "Activity" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'STRAVA';
ALTER TABLE "Activity" ADD COLUMN "healthRecordId" TEXT;
ALTER TABLE "Activity" ADD COLUMN "stravaValues" JSONB;
ALTER TABLE "Activity" ADD COLUMN "customName" TEXT;
CREATE UNIQUE INDEX "Activity_healthRecordId_key" ON "Activity"("healthRecordId");

CREATE TABLE "WorkoutHealthDetail" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "healthRecordId" TEXT NOT NULL,
    "sportType" TEXT NOT NULL,
    "startAt" TIMESTAMP(3) NOT NULL,
    "durationSeconds" INTEGER NOT NULL,
    "distanceMeters" DOUBLE PRECISION,
    "averageHeartrate" DOUBLE PRECISION,
    "maxHeartrate" DOUBLE PRECISION,
    "heartRateSamples" INTEGER NOT NULL DEFAULT 0,
    "driftPercent" DOUBLE PRECISION,
    "series" JSONB NOT NULL,
    "splits" JSONB NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkoutHealthDetail_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WorkoutHealthDetail_healthRecordId_key" ON "WorkoutHealthDetail"("healthRecordId");
CREATE INDEX "WorkoutHealthDetail_userId_startAt_idx" ON "WorkoutHealthDetail"("userId", "startAt");
ALTER TABLE "WorkoutHealthDetail" ADD CONSTRAINT "WorkoutHealthDetail_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WorkoutHealthDetail" ADD CONSTRAINT "WorkoutHealthDetail_healthRecordId_fkey" FOREIGN KEY ("healthRecordId") REFERENCES "MobileHealthRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;
