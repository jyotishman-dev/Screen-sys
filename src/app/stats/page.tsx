import type { Metadata } from "next";
import Link from "next/link";

import { prisma } from "@/lib/db";
import { PRODUCT_NAME } from "@/lib/constants";

// Live counts straight from the database on every request.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Stats",
  robots: { index: false },
};

export default async function StatsPage() {
  const [devices, recordings, trialAttempts] = await Promise.all([
    prisma.device.count(),
    prisma.recording.count(),
    prisma.trialAttempt.count(),
  ]);

  const stats = [
    { label: "Total recordings", value: recordings + trialAttempts, note: "Recordings + trial attempts" },
    { label: "Devices", value: devices, note: "Browsers that have recorded" },
    { label: "Recordings", value: recordings, note: "Logged by the recorder" },
    { label: "Trial attempts", value: trialAttempts, note: "From the older /try flow" },
  ];

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 p-4 sm:p-6">
      <header className="flex items-center justify-between gap-4">
        <Link href="/" className="font-heading text-lg font-semibold tracking-tight">
          {PRODUCT_NAME}
        </Link>
        <span className="text-xs text-muted-foreground">Live from the database</span>
      </header>

      <h1 className="font-heading text-2xl font-semibold tracking-tight sm:text-3xl">Stats</h1>

      <div className="grid gap-4 sm:grid-cols-2">
        {stats.map((s, i) => (
          <div
            key={s.label}
            className={`rounded-[1.75rem] border border-border bg-card p-5 ${i === 0 ? "sm:col-span-2" : ""}`}
          >
            <p className="text-sm text-muted-foreground">{s.label}</p>
            <p className={`font-heading font-semibold tabular-nums ${i === 0 ? "text-5xl" : "text-3xl"}`}>
              {s.value.toLocaleString("en-US")}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{s.note}</p>
          </div>
        ))}
      </div>
    </main>
  );
}
