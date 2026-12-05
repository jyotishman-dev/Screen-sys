import { z } from "zod";

export const deviceIdSchema = z.string().min(1).max(100);

const fraction = z.number().min(0).max(1);

const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i);

/** Mirrors `Background` in lib/recording/background.ts. */
export const backgroundSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none") }),
  z.object({ type: z.literal("solid"), color: hexColor }),
  z.object({ type: z.literal("gradient"), colors: z.array(hexColor).min(2).max(4), angle: z.number().finite() }),
  // The image itself never leaves the browser — only its local id.
  z.object({ type: z.literal("image"), imageId: z.string().regex(/^[\w-]{1,100}$/) }),
  z.object({ type: z.literal("screen") }),
]);

export const createRecordingSchema = z.object({
  deviceId: deviceIdSchema,
  durationSeconds: z.number().int().min(0),
  pausedSeconds: z.number().int().min(0).default(0),
  background: backgroundSchema.nullish(),
  screenScale: fraction.nullish(),
  format: z.enum(["mp4", "webm"]),
  mimeType: z.string().max(200).nullish(),
  sizeBytes: z.number().int().min(0),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  includeWebcam: z.boolean(),
  includeMic: z.boolean(),
  faceFrame: z
    .object({ width: fraction, height: fraction, borderRadius: fraction, x: fraction, y: fraction })
    .nullish(),
  crop: z.object({
    top: z.number().min(0).max(0.5),
    bottom: z.number().min(0).max(0.5),
    left: z.number().min(0).max(0.5),
    right: z.number().min(0).max(0.5),
  }),
});

export type CreateRecordingInput = z.input<typeof createRecordingSchema>;
