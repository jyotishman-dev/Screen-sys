"use client";

import { useEffect, useState } from "react";

import { statsApi } from "@/lib/api";

/** 37 → "37", 112 → "100+", 187 → "150+", 237 → "200+", 1450 → "1.4k+".
 * Rounds *down* in steps of 50, so the claim is always true. */
export function formatRecordingCount(n: number): string {
  if (n < 50) return String(n);
  if (n < 1000) return `${Math.floor(n / 50) * 50}+`;
  const k = Math.floor(n / 100) / 10;
  return `${Number.isInteger(k) ? k : k.toFixed(1)}k+`;
}

// "● 200+ recordings" pill for the header. Fetched client-side so it never
// holds up the recorder itself; renders nothing until the number arrives,
// if the request fails, or while the total is still zero.
export function RecordingsBadge() {
  const [total, setTotal] = useState<number | null>(null);

  useEffect(() => {
    statsApi
      .get()
      .then(({ totalRecordings }) => setTotal(totalRecordings))
      .catch(() => {});
  }, []);

  if (!total) return null;

  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs text-muted-foreground"
      title={`${total.toLocaleString()} recordings made with this app`}
    >
      <span className="relative flex h-2 w-2">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
      </span>
      <span>
        <span className="font-semibold text-foreground">{formatRecordingCount(total)}</span> recordings
      </span>
    </span>
  );
}
