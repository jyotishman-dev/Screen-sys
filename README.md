# Screensy

Windows-friendly screen recorder: screen share + face cam + custom wallpaper
backgrounds, composited and recorded entirely in the browser. No account is
needed. (Repo/package names still say `screen-recorder` internally.)

## Stack

A single **Next.js 16** app (App Router), run with **Bun**:

- **Frontend + recording engine:** screen/webcam capture, canvas compositing
  and `MediaRecorder`, all client-side.
- **API:** Next.js route handlers under `src/app/api`.
- **Database:** PostgreSQL via **Prisma 7** (`prisma/`).

### Storage model

Recordings are **never uploaded**. The browser records the video and
downloads it straight to the user's machine. The server stores only
metadata about each recording in the `Recording` table: duration, paused
time, wallpaper, format, size, resolution, webcam/mic usage, face-cam frame,
crop and user agent. Each row is linked to an anonymous `Device`, keyed by
the UUID kept in localStorage (`src/lib/device-id.ts`).

## Layout

```
prisma/
  schema.prisma        Device, Wallpaper, Recording, TrialAttempt
  migrations/
  seed.ts              curated default wallpapers
src/
  app/
    page.tsx           the recorder
    api/health         GET
    api/v1/wallpapers  GET   default wallpapers
    api/v1/recordings  POST  log a finished recording's metadata (upserts Device)
    api/v1/try/*       track / status / stats / devices (stats + devices need ?key=TRY_STATS_KEY)
  lib/
    db.ts              Prisma client (node-postgres adapter)
    validation.ts      zod request schemas
    api.ts             client-side fetch wrapper
    recording/         capture, compositor, recorder, use-screen-recording hook
  generated/prisma/    generated Prisma client (gitignored)
```

## Getting started

```bash
cp .env.example .env     # set DATABASE_URL and TRY_STATS_KEY
bun install              # also runs `prisma generate`
bun run db:migrate       # apply migrations
bun run db:seed          # seed the default wallpapers
bun run dev              # http://localhost:3000
```

Other scripts: `bun run build`, `bun run start`, `bun run lint`,
`bun run type-check`, `bun run db:deploy` (apply migrations in production),
`bun run db:studio`.

### Prisma notes (v7)

The `prisma-client` generator writes to `src/generated/prisma`. Prisma 7
doesn't read the connection string from `schema.prisma`:

- The CLI gets it from `prisma.config.ts`, which loads `.env`.
- The app passes it to `PrismaClient` through `@prisma/adapter-pg` in
  `src/lib/db.ts`.

## Notes

- The compositor's draw loop uses a worker-driven `setInterval`, not
  `requestAnimationFrame`. Browsers pause rAF when the recorder tab is in
  the background, which used to freeze the video.
- Share a different window or the whole screen, not this tab. Sharing the
  recorder tab causes an infinite mirror effect.
