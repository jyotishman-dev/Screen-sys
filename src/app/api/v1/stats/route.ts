import { prisma } from "@/lib/db";

// Read from the DB on request, not prerendered at build time.
export const dynamic = "force-dynamic";

/**
 * GET /api/v1/stats
 *
 * Public social-proof counter for the header badge. For now "recordings"
 * counts both logged recordings and trial attempts (the older /try flow),
 * so history from before recordings were logged still counts. Only the
 * total leaves the server — no per-device data.
 */
export async function GET() {
  const [recordings, trialAttempts] = await Promise.all([prisma.recording.count(), prisma.trialAttempt.count()]);
  return Response.json(
    { totalRecordings: recordings + trialAttempts },
    // Shared caches can hold it for a minute; it's a vanity number.
    { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" } }
  );
}
