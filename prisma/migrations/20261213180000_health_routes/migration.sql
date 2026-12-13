-- GPS track and elevation of Health workouts.
ALTER TABLE "WorkoutHealthDetail" ADD COLUMN "elevationGain" DOUBLE PRECISION;
ALTER TABLE "WorkoutHealthDetail" ADD COLUMN "polyline" TEXT;
