-- Backgrounds are now defined client-side (src/lib/recording/background.ts)
-- instead of being fetched from the Wallpaper table, so a recording stores
-- the background itself. "wallpaperId" is kept for older rows.
ALTER TABLE "Recording" ADD COLUMN "background" JSONB,
ADD COLUMN "screenScale" DOUBLE PRECISION;
