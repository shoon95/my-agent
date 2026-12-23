-- Additive: the previous release never reads these columns.
ALTER TABLE "space_members" ADD COLUMN "routinesPausedAt" TIMESTAMP(3), ADD COLUMN "routinesResumeAt" TIMESTAMP(3);
