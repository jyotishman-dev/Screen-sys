"use client";

import { RotateCcw } from "lucide-react";

import { DEFAULT_FACE_FRAME, scaleFaceFrame, type FaceFrame } from "@/lib/recording/face-frame";
import { FACE_LABEL_MAX_LENGTH } from "@/lib/recording/layouts";

// Size / corner-rounding controls for the face-cam overlay. Moving it and
// changing its width or height on their own happen directly on the
// preview (see FaceFrameEditor), so there are no numeric width/height
// fields here — just a proportional size slider as a quick alternative to
// dragging a corner, the corner rounding, and an optional name label
// (a little pill drawn on the bottom of the face cam, like a lower-third —
// e.g. "Jane Doe · @jane"; leave it empty for none).

const SIZE_MIN = 0.04;
const SIZE_MAX = 0.6;

export function FaceFrameControls({
  faceFrame,
  onFaceFrameChange,
  faceLabel,
  onFaceLabelChange,
  disabled = false,
}: {
  faceFrame: FaceFrame;
  onFaceFrameChange: (frame: FaceFrame) => void;
  faceLabel: string;
  onFaceLabelChange: (label: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-4 rounded-[1.75rem] border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">Face cam frame</p>
        <button
          type="button"
          onClick={() => onFaceFrameChange(DEFAULT_FACE_FRAME)}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <RotateCcw className="h-3 w-3" />
          Reset
        </button>
      </div>

      {disabled && <p className="text-xs text-muted-foreground">Turn the face cam on to customize it.</p>}

      <div className={disabled ? "pointer-events-none space-y-4 opacity-50" : "space-y-4"}>
        <label className="flex items-center gap-3 text-sm">
          <span className="w-16 shrink-0 text-muted-foreground">Size</span>
          <input
            type="range"
            min={SIZE_MIN}
            max={SIZE_MAX}
            step={0.005}
            value={Math.min(SIZE_MAX, Math.max(SIZE_MIN, faceFrame.width))}
            onChange={(e) => onFaceFrameChange(scaleFaceFrame(faceFrame, Number(e.target.value) / faceFrame.width))}
            className="flex-1 accent-primary"
            aria-label="Face cam frame size"
          />
        </label>

        <label className="flex items-center gap-3 text-sm">
          <span className="w-16 shrink-0 text-muted-foreground">Corners</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={faceFrame.borderRadius}
            onChange={(e) => onFaceFrameChange({ ...faceFrame, borderRadius: Number(e.target.value) })}
            className="flex-1 accent-primary"
            aria-label="Face cam frame corner rounding"
          />
        </label>

        <label className="flex items-center gap-3 text-sm">
          <span className="w-16 shrink-0 text-muted-foreground">Label</span>
          <input
            type="text"
            value={faceLabel}
            onChange={(e) => onFaceLabelChange(e.target.value)}
            maxLength={FACE_LABEL_MAX_LENGTH}
            placeholder="Optional — e.g. your name or @handle"
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-sm placeholder:text-muted-foreground/70"
            aria-label="Name label shown on the face cam (optional)"
          />
        </label>

        <p className="text-xs text-muted-foreground">
          Hover the frame on the preview to edit it: drag to move, pull an edge to change its width or height, or
          pull a corner (or scroll) to scale it.
        </p>
      </div>
    </div>
  );
}
