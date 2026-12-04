import { jsonError, userAgentOf } from "@/lib/api-helpers";
import { prisma } from "@/lib/db";
import { createRecordingSchema } from "@/lib/validation";

/**
 * POST /api/v1/recordings
 *
 * Stores metadata about one finished recording (the video itself never
 * leaves the browser). Creates the Device row on first sight and refreshes
 * its user agent / lastSeenAt otherwise.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = createRecordingSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(parsed.error.issues[0]?.message ?? "Invalid body", 400);
  }
  const { deviceId, wallpaperId, faceFrame, ...data } = parsed.data;
  const userAgent = userAgentOf(request);

  const recording = await prisma.$transaction(async (tx) => {
    await tx.device.upsert({
      where: { id: deviceId },
      create: { id: deviceId, userAgent },
      update: { userAgent },
    });

    // An unknown wallpaper id is stored as null rather than rejecting the row.
    const wallpaper = wallpaperId
      ? await tx.wallpaper.findUnique({ where: { id: wallpaperId }, select: { id: true } })
      : null;

    return tx.recording.create({
      data: {
        ...data,
        deviceId,
        wallpaperId: wallpaper?.id ?? null,
        faceFrame: faceFrame ?? undefined,
        userAgent,
      },
      select: { id: true },
    });
  });

  return Response.json({ id: recording.id }, { status: 201 });
}
