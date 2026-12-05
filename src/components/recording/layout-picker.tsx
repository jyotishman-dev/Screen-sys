"use client";

import { faceFrameRadius, faceFrameRect, type FaceFrame } from "@/lib/recording/face-frame";
import { LAYOUT_PRESETS, screenRect, type LayoutPreset, type ScreenPlacement } from "@/lib/recording/layouts";

// One-click layouts: each sets the screen's size/position, the face cam's
// frame, and whether the camera shows at all. Thumbnails are drawn from
// the layout's own numbers, so they always match what you'll get. Usable
// mid-recording too, to switch between scenes.

const W = 1920;
const H = 1080;

function near(a: number, b: number) {
  return Math.abs(a - b) < 0.005;
}

function isActive(layout: LayoutPreset, screen: ScreenPlacement, frame: FaceFrame, camOn: boolean) {
  if (layout.camera !== camOn) return false;
  if (layout.screen.visible !== screen.visible) return false;
  if (screen.visible && !(near(layout.screen.scale, screen.scale) && near(layout.screen.x, screen.x) && near(layout.screen.y, screen.y))) {
    return false;
  }
  if (!camOn) return true;
  const f = layout.faceFrame;
  return near(f.width, frame.width) && near(f.height, frame.height) && near(f.x, frame.x) && near(f.y, frame.y);
}

export function LayoutPicker({
  screenPlacement,
  faceFrame,
  camOn,
  onApply,
  compact = false,
}: {
  screenPlacement: ScreenPlacement;
  faceFrame: FaceFrame;
  camOn: boolean;
  onApply: (layout: LayoutPreset) => void;
  /** No card wrapper — for embedding under the preview while recording. */
  compact?: boolean;
}) {
  const grid = (
    <div className="grid grid-cols-5 gap-2">
      {LAYOUT_PRESETS.map((layout) => {
        const active = isActive(layout, screenPlacement, faceFrame, camOn);
        return (
          <button
            key={layout.id}
            type="button"
            onClick={() => onApply(layout)}
            aria-pressed={active}
            title={layout.name}
            className="group flex flex-col items-center gap-1.5 text-[11px] text-muted-foreground"
          >
            <LayoutThumb layout={layout} active={active} />
            <span className={`leading-tight ${active ? "font-medium text-foreground" : "group-hover:text-foreground"}`}>
              {layout.name}
            </span>
          </button>
        );
      })}
    </div>
  );

  if (compact) return grid;

  return (
    <div className="space-y-2 rounded-[1.75rem] border border-border bg-card p-4">
      <p className="text-sm font-medium">Layout</p>
      {grid}
    </div>
  );
}

function LayoutThumb({ layout, active }: { layout: LayoutPreset; active: boolean }) {
  const s = screenRect(layout.screen, W, H);
  const f = faceFrameRect(layout.faceFrame, W, H);
  const r = faceFrameRadius(layout.faceFrame, f);
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;

  return (
    <span
      className={`relative block aspect-video w-full overflow-hidden rounded-md bg-gradient-to-br from-primary/25 to-primary/5 ring-2 ring-offset-2 ring-offset-card transition ${
        active ? "ring-primary" : "ring-transparent group-hover:ring-border"
      }`}
    >
      {layout.screen.visible && (
        <span
          className="absolute rounded-[2px] bg-foreground/70"
          style={{ left: pct(s.x, W), top: pct(s.y, H), width: pct(s.w, W), height: pct(s.h, H) }}
        />
      )}
      {layout.camera && (
        <span
          className="absolute border border-white bg-primary"
          style={{
            left: pct(f.x, W),
            top: pct(f.y, H),
            width: pct(f.w, W),
            height: pct(f.h, H),
            borderRadius: `${(r / f.w) * 100}% / ${(r / f.h) * 100}%`,
          }}
        />
      )}
    </span>
  );
}
