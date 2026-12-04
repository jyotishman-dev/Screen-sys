import { hasStatsKey, jsonError } from "@/lib/api-helpers";
import { prisma } from "@/lib/db";

/**
 * GET /api/v1/try/stats?key=...
 *
 * Usage totals, guarded by the TRY_STATS_KEY shared secret.
 */
export async function GET(request: Request) {
  if (!hasStatsKey(request)) return jsonError("Forbidden", 403);

  const [totalAttempts, distinctAttemptDevices, uniqueDevices, recordings] = await Promise.all([
    prisma.trialAttempt.count(),
    prisma.trialAttempt.groupBy({ by: ["deviceId"] }),
    prisma.device.count(),
    prisma.recording.aggregate({ _count: { _all: true }, _sum: { durationSeconds: true } }),
  ]);

  return Response.json({
    totalAttempts,
    uniqueTrialDevices: distinctAttemptDevices.length,
    uniqueDevices,
    totalRecordings: recordings._count._all,
    totalDurationSeconds: recordings._sum.durationSeconds ?? 0,
  });
}
