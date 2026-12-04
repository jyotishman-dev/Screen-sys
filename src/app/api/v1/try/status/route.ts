import { jsonError } from "@/lib/api-helpers";
import { prisma } from "@/lib/db";
import { deviceIdSchema } from "@/lib/validation";

/** GET /api/v1/try/status?deviceId=...: how many trial attempts this device has logged. */
export async function GET(request: Request) {
  const parsed = deviceIdSchema.safeParse(new URL(request.url).searchParams.get("deviceId"));
  if (!parsed.success) return jsonError("Invalid deviceId", 400);

  const count = await prisma.trialAttempt.count({ where: { deviceId: parsed.data } });
  return Response.json({ count });
}
