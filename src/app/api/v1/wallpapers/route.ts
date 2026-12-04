import { prisma } from "@/lib/db";

// Read from the DB on every request, not prerendered at build time.
export const dynamic = "force-dynamic";

/** GET /api/v1/wallpapers: the curated default wallpapers (seeded by prisma/seed.ts). */
export async function GET() {
  const wallpapers = await prisma.wallpaper.findMany({
    where: { isDefault: true },
    orderBy: { createdAt: "asc" },
  });
  return Response.json({ wallpapers });
}
