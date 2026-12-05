"use client";

import { Camera } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";

import {
  faceFrameRadius,
  faceFrameRect,
  moveFaceFrame,
  nudgeFaceFrame,
  resizeFaceFrame,
  scaleFaceFrame,
  type FaceFrame,
  type FaceFrameHandle,
} from "@/lib/recording/face-frame";
import { CANVAS_HEIGHT, CANVAS_WIDTH } from "@/lib/recording/use-screen-recording";

// Sits directly over the preview canvas, exactly on top of where the
// compositor draws the face frame, and lets it be edited in place:
//
// - hover it (or tap it, on touch) to reveal the outline + handles
// - drag the body to move it
// - drag an edge handle to change just the width or just the height
// - drag a corner handle to scale it proportionally
// - mouse wheel over it scales it around its centre
// - keyboard: arrows move, + / - scale
//
// The canvas is always rendered at the full 16:9 aspect of the render
// canvas, so its on-screen box is a uniform scale of the 1920x1080 one —
// dividing a pointer delta in CSS px by the preview's rendered size gives
// it straight in FaceFrame's own (fractional) units.

const CANVAS_ASPECT_RATIO = CANVAS_WIDTH / CANVAS_HEIGHT;

const HANDLES: { handle: FaceFrameHandle; style: CSSProperties; cursor: string; corner: boolean }[] = [
  { handle: "nw", style: { left: "0%", top: "0%" }, cursor: "cursor-nwse-resize", corner: true },
  { handle: "ne", style: { left: "100%", top: "0%" }, cursor: "cursor-nesw-resize", corner: true },
  { handle: "sw", style: { left: "0%", top: "100%" }, cursor: "cursor-nesw-resize", corner: true },
  { handle: "se", style: { left: "100%", top: "100%" }, cursor: "cursor-nwse-resize", corner: true },
  { handle: "n", style: { left: "50%", top: "0%" }, cursor: "cursor-ns-resize", corner: false },
  { handle: "s", style: { left: "50%", top: "100%" }, cursor: "cursor-ns-resize", corner: false },
  { handle: "w", style: { left: "0%", top: "50%" }, cursor: "cursor-ew-resize", corner: false },
  { handle: "e", style: { left: "100%", top: "50%" }, cursor: "cursor-ew-resize", corner: false },
];

interface DragState {
  mode: "move" | FaceFrameHandle;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startFrame: FaceFrame;
  /** Rendered size of the preview, in CSS px. */
  boxW: number;
  boxH: number;
}

export function FaceFrameEditor({
  faceFrame,
  onFaceFrameChange,
  showPlaceholder,
}: {
  faceFrame: FaceFrame;
  onFaceFrameChange: (frame: FaceFrame) => void;
  /** True before the camera is live (nothing drawn on the canvas yet), so
   * the frame's spot is marked with a translucent stand-in. */
  showPlaceholder: boolean;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  // Selected via tap/click/focus — keeps the handles showing without
  // hover, which is what makes this usable on touch screens.
  const [active, setActive] = useState(false);
  const [dragging, setDragging] = useState(false);

  // Latest values for the native wheel listener below (attached once).
  const latestRef = useRef({ faceFrame, onFaceFrameChange });
  useEffect(() => {
    latestRef.current = { faceFrame, onFaceFrameChange };
  });

  // Wheel-to-scale. A native non-passive listener because React's onWheel
  // is passive, so it couldn't stop the page scrolling underneath.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    function onWheel(e: WheelEvent) {
      e.preventDefault();
      const { faceFrame, onFaceFrameChange } = latestRef.current;
      onFaceFrameChange(scaleFaceFrame(faceFrame, Math.exp(-e.deltaY * 0.0015)));
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Deselect when the user taps/clicks anywhere else.
  useEffect(() => {
    if (!active) return;
    function onPointerDown(e: globalThis.PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setActive(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [active]);

  const rect = faceFrameRect(faceFrame, CANVAS_WIDTH, CANVAS_HEIGHT);
  const radius = faceFrameRadius(faceFrame, rect);
  // Percentages resolve against the element's own width/height, which
  // differ for a non-square frame — give the two axes separate values.
  const borderRadius = `${(radius / rect.w) * 100}% / ${(radius / rect.h) * 100}%`;
  const frameStyle: CSSProperties = {
    left: `${(rect.x / CANVAS_WIDTH) * 100}%`,
    top: `${(rect.y / CANVAS_HEIGHT) * 100}%`,
    width: `${(rect.w / CANVAS_WIDTH) * 100}%`,
    height: `${(rect.h / CANVAS_HEIGHT) * 100}%`,
  };

  function beginDrag(e: PointerEvent<HTMLElement>, mode: DragState["mode"]) {
    if (e.button !== 0) return;
    const box = rootRef.current?.parentElement?.getBoundingClientRect();
    if (!box || !box.width || !box.height) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      mode,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startFrame: faceFrame,
      boxW: box.width,
      boxH: box.height,
    };
    setActive(true);
    setDragging(true);
    rootRef.current?.focus({ preventScroll: true });
  }

  function handlePointerMove(e: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const delta = {
      dx: (e.clientX - drag.startClientX) / drag.boxW,
      dy: (e.clientY - drag.startClientY) / drag.boxH,
    };
    onFaceFrameChange(
      drag.mode === "move"
        ? moveFaceFrame(drag.startFrame, delta)
        : resizeFaceFrame(drag.startFrame, drag.mode, delta, CANVAS_ASPECT_RATIO)
    );
  }

  function endDrag(e: PointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const directions: Record<string, Parameters<typeof nudgeFaceFrame>[1]> = {
      ArrowUp: "up",
      ArrowDown: "down",
      ArrowLeft: "left",
      ArrowRight: "right",
    };
    if (directions[e.key]) {
      e.preventDefault();
      onFaceFrameChange(nudgeFaceFrame(faceFrame, directions[e.key]));
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      onFaceFrameChange(scaleFaceFrame(faceFrame, 1.08));
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      onFaceFrameChange(scaleFaceFrame(faceFrame, 1 / 1.08));
    } else if (e.key === "Escape") {
      setActive(false);
      rootRef.current?.blur();
    }
  }

  const showControls = active || dragging;

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      role="group"
      aria-label="Face cam frame. Drag to move, drag the handles to resize. Arrow keys move it, plus and minus resize it."
      onPointerDown={(e) => beginDrag(e, "move")}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={handleKeyDown}
      onFocus={() => setActive(true)}
      className={`group absolute z-10 touch-none select-none outline-none ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
      style={frameStyle}
    >
      {showPlaceholder && (
        <div
          className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/35 text-white/90"
          style={{ borderRadius }}
        >
          <Camera className="h-[22%] max-h-6 min-h-3 w-auto" />
        </div>
      )}

      {/* Selection outline — at the frame's real size and shape. */}
      <div
        className={`pointer-events-none absolute inset-0 border-2 border-dashed border-white/90 shadow-[0_0_0_1px_rgba(0,0,0,0.35)] transition-opacity ${
          showControls ? "opacity-100" : "opacity-0 group-hover:opacity-100"
        }`}
        style={{ borderRadius }}
      />

      {HANDLES.map(({ handle, style, cursor, corner }) => (
        <div
          key={handle}
          onPointerDown={(e) => beginDrag(e, handle)}
          aria-hidden
          // Generous invisible hit area around a small visible knob.
          className={`absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center transition-opacity ${cursor} ${
            showControls ? "opacity-100" : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100"
          }`}
          style={style}
        >
          <span
            className={`block border border-black/40 bg-white shadow ${
              corner
                ? "h-3 w-3 rounded-[3px]"
                : handle === "n" || handle === "s"
                  ? "h-1.5 w-4 rounded-full"
                  : "h-4 w-1.5 rounded-full"
            }`}
          />
        </div>
      ))}
    </div>
  );
}
