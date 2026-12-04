import { jsonError, userAgentOf } from "@/lib/api-helpers";
import { prisma } from "@/lib/db";
import { deviceIdSchema } from "@/lib/validation";

/**
 * POST /api/v1/try/track
 *
 * Logs one trial attempt for this device. Always creates a new row and
 * never blocks.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = deviceIdSchema.safeParse(body?.deviceId);
  if (!parsed.success) return jsonError("Invalid deviceId", 400);

  const deviceId = parsed.data;
  const userAgent = userAgentOf(request);
  await prisma.$transaction([
    prisma.device.upsert({
      where: { id: deviceId },
      create: { id: deviceId, userAgent },
      update: { userAgent },
    }),
    prisma.trialAttempt.create({ data: { deviceId } }),
  ]);

  return Response.json({ ok: true }, { status: 201 });
}
