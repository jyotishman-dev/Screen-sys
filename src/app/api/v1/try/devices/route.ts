import { hasStatsKey, jsonError } from "@/lib/api-helpers";
import { prisma } from "@/lib/db";

/**
 * GET /api/v1/try/devices?key=...
 *
 * Every known device with its recording and trial counts, most recordings
 * first. Same shared-secret guard as /stats.
 */
export async function GET(request: Request) {
  if (!hasStatsKey(request)) return jsonError("Forbidden", 403);

  const devices = await prisma.device.findMany({
    select: {
      id: true,
      createdAt: true,
      lastSeenAt: true,
      _count: { select: { recordings: true, trialAttempts: true } },
    },
    orderBy: { recordings: { _count: "desc" } },
  });

  return Response.json({
    devices: devices.map((d) => ({
      deviceId: d.id,
      recordings: d._count.recordings,
      count: d._count.trialAttempts,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
    })),
  });
}
