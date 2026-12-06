// What's drawn behind the screen share. Entirely client-side: presets are
// plain colour data (no image files, no API round-trip), drawn straight
// onto the canvas with createLinearGradient / fillRect. That also means a
// custom background built with the colour wheel is just as cheap as a
// preset — it's the same data shape.
//
// `none` is special: there's nothing to show around the screen, so the
// compositor draws the screen share full-bleed (see compositor.ts).
// `image` points at a user-uploaded picture kept in IndexedDB (see
// image-store.ts) — never uploaded anywhere. `screen` is a zoomed,
// blurred copy of the shared screen itself.

export type Background =
  | { type: "none" }
  | { type: "solid"; color: string }
  /** `angle` is a CSS linear-gradient angle in degrees (0 = towards the
   * top, 90 = towards the right) so the same value drives both the canvas
   * draw and the CSS thumbnail. */
  | { type: "gradient"; colors: string[]; angle: number }
  | { type: "image"; imageId: string }
  | { type: "screen" };

export interface BackgroundPreset {
  id: string;
  name: string;
  background: Background;
}

const DIAGONAL = 135;

function preset(id: string, name: string, colors: string[]): BackgroundPreset {
  return { id, name, background: { type: "gradient", colors, angle: DIAGONAL } };
}

// The 15 gradients that used to be served as SVGs from public/wallpapers
// (and listed via GET /api/v1/wallpapers) — same colours, now inline.
export const BACKGROUND_PRESETS: BackgroundPreset[] = [
  preset("sunset", "Sunset", ["#ff7e5f", "#feb47b", "#ff6a88"]),
  preset("ocean", "Ocean", ["#2193b0", "#6dd5ed"]),
  preset("violet", "Violet", ["#4e54c8", "#8f94fb"]),
  preset("forest", "Forest", ["#134e5e", "#71b280"]),
  preset("midnight", "Midnight", ["#0f2027", "#203a43", "#2c5364"]),
  preset("rose", "Rose", ["#ff9a9e", "#fecfef", "#fbc2eb"]),
  preset("amber", "Amber", ["#fceabb", "#f8b500"]),
  preset("mint", "Mint", ["#00b09b", "#96c93d"]),
  preset("lavender", "Lavender", ["#a18cd1", "#fbc2eb"]),
  preset("slate", "Slate", ["#2c3e50", "#4ca1af"]),
  preset("coral", "Coral", ["#ee9ca7", "#ffdde1"]),
  preset("teal", "Teal", ["#0f9b8e", "#2dd4bf"]),
  preset("peach", "Peach", ["#ffecd2", "#fcb69f"]),
  preset("charcoal", "Charcoal", ["#232526", "#414345"]),
  preset("aurora", "Aurora", ["#12c2e9", "#c471ed", "#f64f59"]),
];

export const NO_BACKGROUND: Background = { type: "none" };
export const DEFAULT_BACKGROUND: Background = BACKGROUND_PRESETS[0].background;

export const BLURRED_SCREEN_BACKGROUND: Background = { type: "screen" };

/** Background blur is stored as 0–1 and maps to up to this many px of
 * blur on the 1920px-wide render canvas. */
export const MAX_BLUR_PX = 48;

/** Whether the blur slider does anything visible for this background —
 * a blurred gradient/solid colour looks identical to the original. */
export function backgroundSupportsBlur(bg: Background): boolean {
  return bg.type === "image" || bg.type === "screen";
}

export function clampBlur(blur: number): number {
  if (!Number.isFinite(blur)) return 0;
  return Math.min(1, Math.max(0, blur));
}

/** Stable identity for comparing / de-duplicating backgrounds. */
export function backgroundKey(bg: Background): string {
  switch (bg.type) {
    case "none":
      return "none";
    case "solid":
      return `solid:${bg.color.toLowerCase()}`;
    case "gradient":
      return `gradient:${bg.angle}:${bg.colors.map((c) => c.toLowerCase()).join(",")}`;
    case "image":
      return `image:${bg.imageId}`;
    case "screen":
      return "screen";
  }
}

/** CSS `background` value — for swatches/thumbnails in the UI. Image
 * backgrounds need their object URL, which the picker supplies itself. */
export function backgroundCss(bg: Background): string {
  switch (bg.type) {
    case "none":
      return "transparent";
    case "solid":
      return bg.color;
    case "gradient":
      return `linear-gradient(${bg.angle}deg, ${bg.colors.join(", ")})`;
    case "image":
      return "#27272a";
    case "screen":
      return "#27272a";
  }
}

/** Shown in place of an image that hasn't loaded (or was deleted), and of
 * the blurred screen before anything is shared. */
const FALLBACK_BACKGROUND: Background = { type: "gradient", colors: ["#1e1e2e", "#111118"], angle: 135 };

/** Paints a static background over the whole canvas. Mirrors CSS
 * linear-gradient's geometry, so the recorded frame matches the swatch
 * exactly. `image` is the decoded picture for an image background;
 * `blurPx` applies to images only. (The blurred-screen background is
 * drawn per frame by the compositor itself, not here.) */
/** A 2D context on either a page canvas or an OffscreenCanvas (worker). */
export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** A decoded background picture: an <img> on the page, or an ImageBitmap
 * once handed to the compositor worker. */
export type BackgroundImage = HTMLImageElement | ImageBitmap;

function imageSize(image: BackgroundImage): { w: number; h: number } {
  return "naturalWidth" in image ? { w: image.naturalWidth, h: image.naturalHeight } : { w: image.width, h: image.height };
}

export function paintBackground(
  ctx: Ctx2D,
  bg: Background,
  width: number,
  height: number,
  image: BackgroundImage | null = null,
  blurPx = 0
) {
  if (bg.type === "none") {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, width, height);
    return;
  }
  if (bg.type === "screen") {
    paintBackground(ctx, FALLBACK_BACKGROUND, width, height);
    return;
  }
  if (bg.type === "image") {
    paintBackground(ctx, FALLBACK_BACKGROUND, width, height);
    if (!image) return;
    ctx.save();
    if (blurPx > 0) ctx.filter = `blur(${blurPx}px)`;
    // Inflate past the edges while blurred, so the blur's transparent
    // fringe falls off-canvas instead of showing as a dark border.
    const pad = blurPx * 2;
    const { w, h } = imageSize(image);
    drawImageCover(ctx, image, w, h, -pad, -pad, width + pad * 2, height + pad * 2);
    ctx.restore();
    return;
  }
  if (bg.type === "solid") {
    ctx.fillStyle = bg.color;
    ctx.fillRect(0, 0, width, height);
    return;
  }

  // CSS gradient line: passes through the centre at `angle`, long enough
  // that the corners land exactly on the first/last stop.
  const rad = (bg.angle * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  const half = Math.abs((width / 2) * dx) + Math.abs((height / 2) * dy);
  const cx = width / 2;
  const cy = height / 2;
  const gradient = ctx.createLinearGradient(cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half);
  const last = Math.max(1, bg.colors.length - 1);
  bg.colors.forEach((color, i) => gradient.addColorStop(i / last, color));
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
}

/** Like CSS `background-size: cover`: draws a `sw`×`sh` source so it
 * fills the target rect, cropping the overflow (caller clips if needed). */
export function drawImageCover(
  ctx: Ctx2D,
  source: CanvasImageSource,
  sw: number,
  sh: number,
  x: number,
  y: number,
  w: number,
  h: number
) {
  if (!sw || !sh) return;
  const scale = Math.max(w / sw, h / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  ctx.drawImage(source, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

// ── Persistence ──────────────────────────────────────────────────────

const HEX = /^#[0-9a-f]{6}$/i;
const IMAGE_ID = /^[\w-]{1,100}$/;

/** Validates something parsed out of storage back into a Background. */
export function parseBackground(value: unknown): Background | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.type === "none") return NO_BACKGROUND;
  if (v.type === "screen") return BLURRED_SCREEN_BACKGROUND;
  if (v.type === "image" && typeof v.imageId === "string" && IMAGE_ID.test(v.imageId)) {
    return { type: "image", imageId: v.imageId };
  }
  if (v.type === "solid" && typeof v.color === "string" && HEX.test(v.color)) {
    return { type: "solid", color: v.color };
  }
  if (
    v.type === "gradient" &&
    Array.isArray(v.colors) &&
    v.colors.length >= 2 &&
    v.colors.length <= 4 &&
    v.colors.every((c) => typeof c === "string" && HEX.test(c)) &&
    typeof v.angle === "number" &&
    Number.isFinite(v.angle)
  ) {
    return { type: "gradient", colors: v.colors as string[], angle: v.angle };
  }
  return null;
}

const BACKGROUND_KEY = "screensy:background";
const BLUR_KEY = "screensy:background-blur";
const CUSTOM_BACKGROUNDS_KEY = "screensy:custom-backgrounds";
export const MAX_CUSTOM_BACKGROUNDS = 10;

export function readJson(key: string): unknown {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeJson(key: string, value: unknown) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode / disabled storage — it just won't stick.
  }
}

export function loadBackground(): Background {
  return parseBackground(readJson(BACKGROUND_KEY)) ?? DEFAULT_BACKGROUND;
}

export function saveBackground(bg: Background) {
  writeJson(BACKGROUND_KEY, bg);
}

export function loadBackgroundBlur(): number {
  const v = readJson(BLUR_KEY);
  return typeof v === "number" ? clampBlur(v) : 0;
}

export function saveBackgroundBlur(blur: number) {
  writeJson(BLUR_KEY, blur);
}

export function loadCustomBackgrounds(): Background[] {
  const v = readJson(CUSTOM_BACKGROUNDS_KEY);
  if (!Array.isArray(v)) return [];
  return v
    .map(parseBackground)
    .filter((bg): bg is Background => bg !== null && (bg.type === "solid" || bg.type === "gradient"))
    .slice(0, MAX_CUSTOM_BACKGROUNDS);
}

export function saveCustomBackgrounds(list: Background[]) {
  writeJson(CUSTOM_BACKGROUNDS_KEY, list.slice(0, MAX_CUSTOM_BACKGROUNDS));
}
