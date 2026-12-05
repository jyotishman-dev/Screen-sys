// The face-cam overlay's geometry — width, height, corner rounding, and
// position — shared by the compositor (which draws it onto the recorded
// canvas) and the UI (the size/rounding sliders + the drag/resize
// overlay on the preview, see FaceFrameEditor).
//
// Everything here is stored as *fractions* of the canvas rather than
// pixels, so a frame configured against the on-screen preview lands in
// exactly the same spot on the 1920x1080 render canvas regardless of how
// big the preview happens to be rendered.

export interface FaceFrame {
  /** Width, as a fraction of the canvas's own width (0-1). */
  width: number;
  /** Height, as a fraction of the canvas's own height (0-1). */
  height: number;
  /** Corner rounding: 0 is a sharp rectangle, 1 rounds each corner by
   * half the frame's shorter side — a circle when width and height
   * happen to render to the same pixel size, a capsule/pill otherwise. */
  borderRadius: number;
  /** Centre of the frame, as fractions of canvas width/height (0-1). */
  x: number;
  y: number;
}

// Wide open on purpose — these only guard against a degenerate (zero,
// negative, or bigger-than-the-canvas) frame. Direct manipulation on the
// preview uses the larger FACE_FRAME_MIN_DRAG_SIZE so the handles never
// collapse into each other.
export const FACE_FRAME_MIN_WIDTH = 0.01;
export const FACE_FRAME_MAX_WIDTH = 1;
export const FACE_FRAME_MIN_HEIGHT = 0.01;
export const FACE_FRAME_MAX_HEIGHT = 1;

/** Smallest width/height (canvas fractions) reachable by dragging a
 * resize handle on the preview. */
export const FACE_FRAME_MIN_DRAG_SIZE = 0.04;

/** How far one arrow-key press moves the frame, as a fraction of the
 * canvas's own width/height — i.e. the same units as x/y. */
export const FACE_FRAME_NUDGE_STEP = 0.025;

// Matches what the overlay used to be hardcoded to before it became
// configurable: a 220px circle inset 48px from the bottom-right of a
// 1920x1080 canvas.
export const DEFAULT_FACE_FRAME: FaceFrame = {
  width: 220 / 1920,
  height: 220 / 1080,
  borderRadius: 1,
  x: (1920 - 48 - 110) / 1920,
  y: (1080 - 48 - 110) / 1080,
};

export interface FrameRect {
  /** Left edge, in canvas pixels. */
  x: number;
  /** Top edge, in canvas pixels. */
  y: number;
  w: number;
  h: number;
}

function clampWidth(width: number): number {
  return Math.min(FACE_FRAME_MAX_WIDTH, Math.max(FACE_FRAME_MIN_WIDTH, width));
}

function clampHeight(height: number): number {
  return Math.min(FACE_FRAME_MAX_HEIGHT, Math.max(FACE_FRAME_MIN_HEIGHT, height));
}

function clampBorderRadius(radius: number): number {
  return Math.min(1, Math.max(0, radius));
}

/** The frame's box in canvas pixels, given the canvas's real dimensions. */
export function faceFrameRect(frame: FaceFrame, canvasWidth: number, canvasHeight: number): FrameRect {
  const w = canvasWidth * clampWidth(frame.width);
  const h = canvasHeight * clampHeight(frame.height);
  return { x: canvasWidth * frame.x - w / 2, y: canvasHeight * frame.y - h / 2, w, h };
}

/** Corner radius in canvas px — 0 is a sharp rectangle, and half the
 * shorter side (a full stadium/circle shape) at borderRadius 1. */
export function faceFrameRadius(frame: FaceFrame, rect: FrameRect): number {
  return (Math.min(rect.w, rect.h) / 2) * clampBorderRadius(frame.borderRadius);
}

/** Keeps the frame's centre far enough from the edges that the whole
 * frame stays on canvas, and every field within its valid range. Because
 * width/height are already fractions of the canvas's own width/height,
 * half of each lines up directly with x/y's units — no aspect-ratio
 * conversion needed. */
export function clampFaceFramePosition(frame: FaceFrame): FaceFrame {
  const width = clampWidth(frame.width);
  const height = clampHeight(frame.height);
  const halfX = width / 2;
  const halfY = height / 2;
  return {
    width,
    height,
    borderRadius: clampBorderRadius(frame.borderRadius),
    x: Math.min(1 - halfX, Math.max(halfX, frame.x)),
    y: Math.min(1 - halfY, Math.max(halfY, frame.y)),
  };
}

export type FaceFrameNudgeDirection = "up" | "down" | "left" | "right";

const NUDGE_DELTAS: Record<FaceFrameNudgeDirection, { x: number; y: number }> = {
  up: { x: 0, y: -FACE_FRAME_NUDGE_STEP },
  down: { x: 0, y: FACE_FRAME_NUDGE_STEP },
  left: { x: -FACE_FRAME_NUDGE_STEP, y: 0 },
  right: { x: FACE_FRAME_NUDGE_STEP, y: 0 },
};

/** Moves the frame one step (see FACE_FRAME_NUDGE_STEP) in a direction,
 * clamped back onto the canvas — the keyboard alternative to dragging. */
export function nudgeFaceFrame(frame: FaceFrame, direction: FaceFrameNudgeDirection): FaceFrame {
  const delta = NUDGE_DELTAS[direction];
  return clampFaceFramePosition({ ...frame, x: frame.x + delta.x, y: frame.y + delta.y });
}

/** Which side(s) of the frame a resize handle controls. Edge handles
 * change width or height alone; corner handles scale proportionally. */
export type FaceFrameHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/** Pointer movement since the drag started, as canvas fractions. */
export interface DragDelta {
  dx: number;
  dy: number;
}

/** Repositions the frame by a drag delta from where it started. */
export function moveFaceFrame(start: FaceFrame, delta: DragDelta): FaceFrame {
  return clampFaceFramePosition({ ...start, x: start.x + delta.dx, y: start.y + delta.dy });
}

/**
 * Resizes the frame from `start` by dragging `handle`, keeping the
 * opposite edge/corner pinned in place (like any design tool).
 *
 * - Edge handles (n/s/e/w) change only that dimension.
 * - Corner handles scale width and height together, preserving the
 *   frame's aspect ratio. The scale factor is the drag projected onto the
 *   frame's diagonal (in pixels, so a 16:9 canvas doesn't skew it), which
 *   feels natural whichever way the pointer wanders.
 *
 * `aspect` is canvas width / height, needed to compare horizontal and
 * vertical fractions in the same (pixel) units.
 */
export function resizeFaceFrame(start: FaceFrame, handle: FaceFrameHandle, delta: DragDelta, aspect: number): FaceFrame {
  const min = FACE_FRAME_MIN_DRAG_SIZE;
  let left = start.x - start.width / 2;
  let right = start.x + start.width / 2;
  let top = start.y - start.height / 2;
  let bottom = start.y + start.height / 2;

  const east = handle.includes("e");
  const west = handle.includes("w");
  const north = handle.includes("n");
  const south = handle.includes("s");

  if (handle.length === 2) {
    // Corner: proportional scale anchored at the opposite corner.
    const sx = east ? 1 : -1;
    const sy = south ? 1 : -1;
    const w0 = start.width * aspect; // px-proportional units
    const h0 = start.height;
    const along = (sx * delta.dx * aspect * w0 + sy * delta.dy * h0) / (w0 * w0 + h0 * h0);
    let s = 1 + along;

    // Room left before hitting the canvas edge on the growing sides.
    const anchorX = east ? left : right;
    const anchorY = south ? top : bottom;
    const maxW = east ? 1 - anchorX : anchorX;
    const maxH = south ? 1 - anchorY : anchorY;
    const sMax = Math.min(maxW / start.width, maxH / start.height);
    const sMin = Math.max(min / start.width, min / start.height);
    s = Math.min(sMax, Math.max(Math.min(sMin, sMax), s));

    const w = start.width * s;
    const h = start.height * s;
    left = east ? anchorX : anchorX - w;
    right = left + w;
    top = south ? anchorY : anchorY - h;
    bottom = top + h;
  } else {
    if (east) right = Math.min(1, Math.max(left + min, right + delta.dx));
    if (west) left = Math.max(0, Math.min(right - min, left + delta.dx));
    if (south) bottom = Math.min(1, Math.max(top + min, bottom + delta.dy));
    if (north) top = Math.max(0, Math.min(bottom - min, top + delta.dy));
  }

  return clampFaceFramePosition({
    ...start,
    width: right - left,
    height: bottom - top,
    x: (left + right) / 2,
    y: (top + bottom) / 2,
  });
}

/** Scales the frame around its own centre by `factor` (keeping its aspect
 * ratio) — for the size slider, mouse wheel and +/- keys. */
export function scaleFaceFrame(start: FaceFrame, factor: number): FaceFrame {
  const min = FACE_FRAME_MIN_DRAG_SIZE;
  const fMin = Math.max(min / start.width, min / start.height);
  const fMax = Math.min(1 / start.width, 1 / start.height);
  const f = Math.min(fMax, Math.max(Math.min(fMin, fMax), factor));
  return clampFaceFramePosition({ ...start, width: start.width * f, height: start.height * f });
}

const STORAGE_KEY = "screensy:face-frame";

/** Reads the last-used frame back out of localStorage. Returns the
 * default for a first-time visitor, and for anything stored that doesn't
 * still parse as a valid frame (older/corrupt values). */
export function loadFaceFrame(): FaceFrame {
  if (typeof window === "undefined") return DEFAULT_FACE_FRAME;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_FACE_FRAME;
    const parsed = JSON.parse(raw) as Partial<FaceFrame>;
    if (!parsed || typeof parsed !== "object") return DEFAULT_FACE_FRAME;
    const { width, height, borderRadius, x, y } = parsed;
    if (
      typeof width !== "number" ||
      typeof height !== "number" ||
      typeof borderRadius !== "number" ||
      typeof x !== "number" ||
      typeof y !== "number"
    ) {
      // Covers older stored shapes (shape/size) too — they just fail this
      // check and fall back to the default rather than needing a migration.
      return DEFAULT_FACE_FRAME;
    }
    if (![width, height, borderRadius, x, y].every(Number.isFinite)) return DEFAULT_FACE_FRAME;
    return { width: clampWidth(width), height: clampHeight(height), borderRadius: clampBorderRadius(borderRadius), x, y };
  } catch {
    // Private-mode / disabled storage — not worth failing over.
    return DEFAULT_FACE_FRAME;
  }
}

export function saveFaceFrame(frame: FaceFrame): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(frame));
  } catch {
    // Same as above — storage being unavailable just means it won't stick.
  }
}
