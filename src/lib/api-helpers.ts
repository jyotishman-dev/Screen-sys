// Small helpers shared by the route handlers in src/app/api.

export function jsonError(error: string, status: number) {
  return Response.json({ error }, { status });
}

/** Shared-secret guard for the stats endpoints (TRY_STATS_KEY). */
export function hasStatsKey(request: Request): boolean {
  const expected = process.env.TRY_STATS_KEY;
  const key = new URL(request.url).searchParams.get("key");
  return Boolean(expected) && key === expected;
}

/** Trimmed user-agent header, capped so a huge header can't bloat the row. */
export function userAgentOf(request: Request): string | null {
  return request.headers.get("user-agent")?.slice(0, 500) ?? null;
}
