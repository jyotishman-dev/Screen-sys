-- Drop the old user-owned Recording table (it was never written to: its
-- routes were not mounted).
DROP TABLE IF EXISTS "Recording";

-- Wallpapers are no longer owned by users.
ALTER TABLE "Wallpaper" DROP CONSTRAINT IF EXISTS "Wallpaper_ownerId_fkey";
DROP INDEX IF EXISTS "Wallpaper_ownerId_idx";
ALTER TABLE "Wallpaper" DROP COLUMN IF EXISTS "ownerId";

-- Auth was removed.
DROP TABLE IF EXISTS "User";

-- CreateTable
CREATE TABLE "Device" (
    "id" TEXT NOT NULL,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Device_pkey" PRIMARY KEY ("id")
);

-- Backfill one Device per device id already seen in TrialAttempt, so the
-- new foreign key can be added without losing data.
INSERT INTO "Device" ("id", "createdAt", "lastSeenAt")
SELECT "deviceId", MIN("createdAt"), MAX("createdAt")
FROM "TrialAttempt"
GROUP BY "deviceId";

-- CreateTable
CREATE TABLE "Recording" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "durationSeconds" INTEGER NOT NULL,
    "pausedSeconds" INTEGER NOT NULL DEFAULT 0,
    "wallpaperId" TEXT,
    "format" TEXT NOT NULL,
    "mimeType" TEXT,
    "sizeBytes" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "includeWebcam" BOOLEAN NOT NULL,
    "includeMic" BOOLEAN NOT NULL,
    "faceFrame" JSONB,
    "crop" JSONB NOT NULL,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Recording_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Recording_deviceId_idx" ON "Recording"("deviceId");

-- CreateIndex
CREATE INDEX "Recording_createdAt_idx" ON "Recording"("createdAt");

-- AddForeignKey
ALTER TABLE "Recording" ADD CONSTRAINT "Recording_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Recording" ADD CONSTRAINT "Recording_wallpaperId_fkey" FOREIGN KEY ("wallpaperId") REFERENCES "Wallpaper"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrialAttempt" ADD CONSTRAINT "TrialAttempt_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;
