-- RowApp workouts passed on to Strava (opt-in per member).
ALTER TABLE "Account" ADD COLUMN "rowingUploadSince" TIMESTAMP(3);

CREATE TABLE "StravaUpload" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "activityId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StravaUpload_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StravaUpload_userId_recordId_key" ON "StravaUpload"("userId", "recordId");

ALTER TABLE "StravaUpload" ADD CONSTRAINT "StravaUpload_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
