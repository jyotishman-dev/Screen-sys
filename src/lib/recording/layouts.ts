// Where the screen share sits on the canvas, and one-click layout presets
// that set the screen placement + face-cam frame (+ camera on/off)
// together. Like face-frame.ts, everything is in canvas fractions so it's
// resolution-independent.

import { readJson, writeJson } from "@/lib/recording/background";
import { DEFAULT_FACE_FRAME, type FaceFrame } from "@/lib/recording/face-frame";

export interface ScreenPlacement {
  /** Fraction of the canvas the screen fills (it keeps the canvas's 16:9
   * aspect, so this scales both width and height). Ignored — always
   * full-bleed — when the background is `none`. */
  scale: number;
  /** Centre of the screen, as canvas fractions. */
  x: number;
  y: number;
  /** False for camera-only layouts. */
  visible: boolean;
}

export const MIN_SCREEN_SCALE = 0.4;
export const MAX_SCREEN_SCALE = 1;

/** 0.88 centred matches the original fixed 6% margin on each side. */
export const DEFAULT_SCREEN_PLACEMENT: ScreenPlacement = { scale: 0.88, x: 0.5, y: 0.5, visible: true };

/** Keeps every field in range and the whole screen on canvas. */
export function clampScreenPlacement(p: ScreenPlacement): ScreenPlacement {
  const scale = Number.isFinite(p.scale)
    ? Math.min(MAX_SCREEN_SCALE, Math.max(MIN_SCREEN_SCALE, p.scale))
    : DEFAULT_SCREEN_PLACEMENT.scale;
  const half = scale / 2;
  const fit = (v: number) => (Number.isFinite(v) ? Math.min(1 - half, Math.max(half, v)) : 0.5);
  return { scale, x: fit(p.x), y: fit(p.y), visible: p.visible !== false };
}

/** The screen's box in canvas px. */
export function screenRect(p: ScreenPlacement, width: number, height: number) {
  const w = width * p.scale;
  const h = height * p.scale;
  return { x: width * p.x - w / 2, y: height * p.y - h / 2, w, h };
}

export interface LayoutPreset {
  id: string;
  name: string;
  screen: ScreenPlacement;
  faceFrame: FaceFrame;
  /** Whether this layout shows the face cam at all. */
  camera: boolean;
}

/** Fraction-of-height that makes a frame `w` (fraction of width) square in
 * pixels on the 16:9 canvas. */
const square = (w: number) => (w * 1920) / 1080;

export const LAYOUT_PRESETS: LayoutPreset[] = [
  {
    id: "classic",
    name: "Classic",
    screen: DEFAULT_SCREEN_PLACEMENT,
    faceFrame: DEFAULT_FACE_FRAME,
    camera: true,
  },
  {
    id: "big-camera",
    name: "Big camera",
    screen: { scale: 0.8, x: 0.58, y: 0.5, visible: true },
    faceFrame: { width: 0.26, height: square(0.26), borderRadius: 1, x: 0.15, y: 0.74 },
    camera: true,
  },
  {
    id: "side-by-side",
    name: "Side by side",
    screen: { scale: 0.68, x: 0.37, y: 0.5, visible: true },
    faceFrame: { width: 0.25, height: 0.68, borderRadius: 0.12, x: 0.845, y: 0.5 },
    camera: true,
  },
  {
    id: "camera-only",
    name: "Camera only",
    screen: { ...DEFAULT_SCREEN_PLACEMENT, visible: false },
    faceFrame: { width: 0.86, height: 0.86, borderRadius: 0.06, x: 0.5, y: 0.5 },
    camera: true,
  },
  {
    id: "screen-only",
    name: "Screen only",
    screen: DEFAULT_SCREEN_PLACEMENT,
    faceFrame: DEFAULT_FACE_FRAME,
    camera: false,
  },
];

const SCREEN_PLACEMENT_KEY = "screensy:screen-placement";

export function loadScreenPlacement(): ScreenPlacement {
  const v = readJson(SCREEN_PLACEMENT_KEY);
  if (!v || typeof v !== "object") return DEFAULT_SCREEN_PLACEMENT;
  const p = v as Partial<ScreenPlacement>;
  if (typeof p.scale !== "number" || typeof p.x !== "number" || typeof p.y !== "number") {
    return DEFAULT_SCREEN_PLACEMENT;
  }
  return clampScreenPlacement({ scale: p.scale, x: p.x, y: p.y, visible: p.visible !== false });
}

export function saveScreenPlacement(p: ScreenPlacement) {
  writeJson(SCREEN_PLACEMENT_KEY, p);
}

const FACE_LABEL_KEY = "screensy:face-label";
export const FACE_LABEL_MAX_LENGTH = 40;

/** Optional name tag drawn on the face cam (e.g. "Jane Doe · @jane"). */
export function loadFaceLabel(): string {
  const v = readJson(FACE_LABEL_KEY);
  return typeof v === "string" ? v.slice(0, FACE_LABEL_MAX_LENGTH) : "";
}

export function saveFaceLabel(label: string) {
  writeJson(FACE_LABEL_KEY, label);
}
