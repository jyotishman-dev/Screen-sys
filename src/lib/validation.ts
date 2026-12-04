import { z } from "zod";

export const deviceIdSchema = z.string().min(1).max(100);

const fraction = z.number().min(0).max(1);

export const createRecordingSchema = z.object({
  deviceId: deviceIdSchema,
  durationSeconds: z.number().int().min(0),
  pausedSeconds: z.number().int().min(0).default(0),
  wallpaperId: z.string().min(1).max(100).nullish(),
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
