// Draws one composited frame — background (see background.ts), the screen
// share inset with rounded corners (minus a manual crop for tab bars /
// taskbars), and the face-cam overlay with its optional name label.
//
// Pure drawing, no timing and no DOM: the same renderer runs on the page
// (compositor.ts, the fallback path) and inside the compositor worker
// (compositor.worker.ts), so it only ever touches a 2D context and
// whatever frame sources it's handed — <video> elements on the page,
// VideoFrames in the worker.
//
// Anything that doesn't change from frame to frame is drawn once into an
// offscreen canvas and just blitted each frame: the background (a
// full-res blur filter 30 times a second would be wasteful), and the two
// soft drop shadows (screen window + face cam). Canvas shadows are among
// the slowest things a 2D context can draw, and redrawing a ~35px blur
// over most of the frame on every tick was a big chunk of the per-frame
// cost on slower laptops.

import {
  clampBlur,
  DEFAULT_BACKGROUND,
  drawImageCover,
  MAX_BLUR_PX,
  paintBackground,
  type Background,
  type BackgroundImage,
  type Ctx2D,
} from "@/lib/recording/background";
import {
  DEFAULT_FACE_FRAME,
  faceFrameRadius,
  faceFrameRect,
  type FaceFrame,
  type FrameRect,
} from "@/lib/recording/face-frame";
import {
  clampScreenPlacement,
  DEFAULT_SCREEN_PLACEMENT,
  screenRect,
  type ScreenPlacement,
} from "@/lib/recording/layouts";

/** Fractions (0–1) of the raw screen-share video to cut off each edge —
 * for trimming out a browser's tab bar / OS taskbar, since there's no
 * reliable way to detect those automatically. */
export interface ScreenCrop {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export const NO_CROP: ScreenCrop = { top: 0, bottom: 0, left: 0, right: 0 };

/** Everything about the scene that comes from the controls. Plain data, so
 * it can be posted to the worker as-is. */
export interface SceneSettings {
  background: Background;
  backgroundBlur: number;
  screenPlacement: ScreenPlacement;
  screenCrop: ScreenCrop;
  faceFrame: FaceFrame;
  faceLabel: string;
}

export const DEFAULT_SCENE: SceneSettings = {
  background: DEFAULT_BACKGROUND,
  backgroundBlur: 0,
  screenPlacement: DEFAULT_SCREEN_PLACEMENT,
  screenCrop: NO_CROP,
  faceFrame: DEFAULT_FACE_FRAME,
  faceLabel: "",
};

/** A drawable frame plus its intrinsic size (a <video>'s videoWidth, a
 * VideoFrame's displayWidth, …). */
export interface FrameSource {
  image: CanvasImageSource;
  width: number;
  height: number;
}

/** The screen share: a frame to draw, "pending" (shared, but no frame has
 * arrived yet — drawn as a black panel, never the placeholder, so a
 * momentary stall can't flash "your screen goes here" into a recording),
 * or null (nothing shared — the setup preview's placeholder). */
export type ScreenInput = FrameSource | "pending" | null;

// How long the face cam takes to fade from blurred to sharp when it turns on.
const WEBCAM_WARMUP_MS = 1500;

// Proportion of the canvas's own width, so the corners scale correctly
// regardless of the exact canvas size.
const FRAME_RADIUS = 0.025;

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

/** A scratch canvas that works on the page and in a worker. */
function makeCanvas(width: number, height: number): AnyCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function context2d(canvas: AnyCanvas): Ctx2D | null {
  return canvas.getContext("2d") as Ctx2D | null;
}

/** A pre-rendered drop shadow (plus the solid shape under it), keyed by the
 * geometry it was drawn for and only redrawn when that changes. */
interface ShadowSprite {
  key: string;
  canvas: AnyCanvas;
  x: number;
  y: number;
}

export class SceneRenderer {
  private settings: SceneSettings = DEFAULT_SCENE;
  private backgroundImage: BackgroundImage | null = null;
  private bgCache: AnyCanvas | null = null;
  private bgDirty = true;
  // Low-res scratch canvas for the blurred-screen background: blurring a
  // tiny copy and scaling it up is far cheaper than blurring at 1080p,
  // and the upscale adds its own softness anyway.
  private blurScratch: AnyCanvas | null = null;
  private screenShadow: ShadowSprite | null = null;
  private faceShadow: ShadowSprite | null = null;
  // When the face cam's first frame was drawn, for the warm-up fade; null
  // until then.
  private webcamShownAt: number | null = null;

  update(patch: Partial<SceneSettings>) {
    if (patch.background !== undefined || patch.backgroundBlur !== undefined) this.bgDirty = true;
    this.settings = {
      ...this.settings,
      ...patch,
      ...(patch.backgroundBlur !== undefined ? { backgroundBlur: clampBlur(patch.backgroundBlur) } : {}),
      ...(patch.screenPlacement ? { screenPlacement: clampScreenPlacement(patch.screenPlacement) } : {}),
      ...(patch.screenCrop ? { screenCrop: { ...NO_CROP, ...patch.screenCrop } } : {}),
      ...(patch.faceLabel !== undefined ? { faceLabel: patch.faceLabel.trim() } : {}),
    };
  }

  /** The decoded picture for an `image` background (null until loaded). */
  setBackgroundImage(image: BackgroundImage | null) {
    if (this.backgroundImage && this.backgroundImage !== image && "close" in this.backgroundImage) {
      this.backgroundImage.close();
    }
    this.backgroundImage = image;
    this.bgDirty = true;
  }

  /** Restart the face cam's blurred warm-up — call when it (re)appears. */
  restartWebcamWarmup() {
    this.webcamShownAt = null;
  }

  render(ctx: Ctx2D, width: number, height: number, screen: ScreenInput, webcam: FrameSource | null, now: number) {
    this.drawBackground(ctx, width, height, screen);
    this.drawScreenFrame(ctx, width, height, screen);
    if (webcam) this.drawWebcamOverlay(ctx, width, height, webcam, now);
  }

  // ── Background ───────────────────────────────────────────────────────

  private blurPx(width: number): number {
    return this.settings.backgroundBlur * MAX_BLUR_PX * (width / 1920);
  }

  private drawBackground(ctx: Ctx2D, width: number, height: number, screen: ScreenInput) {
    if (this.settings.background.type === "screen" && screen && screen !== "pending") {
      this.drawBlurredScreen(ctx, width, height, screen);
      return;
    }

    if (!this.bgCache || this.bgCache.width !== width || this.bgCache.height !== height) {
      this.bgCache = makeCanvas(width, height);
      this.bgDirty = true;
    }
    if (this.bgDirty) {
      const cacheCtx = context2d(this.bgCache);
      if (cacheCtx) {
        cacheCtx.clearRect(0, 0, width, height);
        paintBackground(cacheCtx, this.settings.background, width, height, this.backgroundImage, this.blurPx(width));
      }
      this.bgDirty = false;
    }
    ctx.drawImage(this.bgCache, 0, 0);
  }

  /** The shared screen itself, zoomed to cover the canvas and blurred. */
  private drawBlurredScreen(ctx: Ctx2D, width: number, height: number, screen: FrameSource) {
    const SCRATCH_W = 320;
    const SCRATCH_H = Math.round((SCRATCH_W * height) / width);
    if (!this.blurScratch || this.blurScratch.width !== SCRATCH_W || this.blurScratch.height !== SCRATCH_H) {
      this.blurScratch = makeCanvas(SCRATCH_W, SCRATCH_H);
    }
    const sctx = context2d(this.blurScratch);
    if (!sctx) return;
    // Always at least a little blur — an unblurred mirror of the screen
    // behind the screen would just look like a rendering glitch.
    const blur = Math.max(1.5, (this.settings.backgroundBlur * MAX_BLUR_PX * SCRATCH_W) / 1920);
    const pad = blur * 2;
    sctx.save();
    sctx.filter = `blur(${blur}px)`;
    drawImageCover(sctx, screen.image, screen.width, screen.height, -pad, -pad, SCRATCH_W + pad * 2, SCRATCH_H + pad * 2);
    sctx.restore();

    ctx.save();
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(this.blurScratch, 0, 0, width, height);
    // Slight darkening so the real screen on top stands out.
    ctx.fillStyle = "rgba(0,0,0,0.18)";
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // ── Screen share ─────────────────────────────────────────────────────

  /** The screen share, scaled down from the canvas edges (so the
   * background shows around it) with rounded corners and a soft shadow —
   * or full-bleed, square-cornered and shadowless with no background. */
  private drawScreenFrame(ctx: Ctx2D, width: number, height: number, screen: ScreenInput) {
    const { background, screenPlacement, screenCrop } = this.settings;
    if (!screenPlacement.visible) return;

    const placement = background.type === "none" ? { ...screenPlacement, scale: 1, x: 0.5, y: 0.5 } : screenPlacement;
    const fullBleed = placement.scale >= 0.999;
    const rect = screenRect(placement, width, height);
    const radius = fullBleed ? 0 : width * FRAME_RADIUS;

    if (!fullBleed) {
      this.screenShadow = shadowSprite(this.screenShadow, rect, radius, {
        color: "rgba(0,0,0,0.35)",
        blur: width * 0.018,
        offsetY: height * 0.01,
        fill: "#111",
      });
      ctx.drawImage(this.screenShadow.canvas, this.screenShadow.x, this.screenShadow.y);
    }

    ctx.save();
    roundedRectPath(ctx, rect.x, rect.y, rect.w, rect.h, radius);
    ctx.clip();
    ctx.fillStyle = "#111";
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    if (screen && screen !== "pending") {
      // Cover-fit, not contain — fills the frame completely (cropping any
      // excess) so there's never a black letterbox/pillarbox bar showing
      // when the shared screen's aspect ratio doesn't exactly match.
      drawCoverCropped(ctx, screen, screenCrop, rect.x, rect.y, rect.w, rect.h);
    } else if (!screen) {
      // Nothing shared at all — the setup-stage preview, showing what the
      // background and face frame will look like before sharing.
      drawScreenPlaceholder(ctx, rect.x, rect.y, rect.w, rect.h);
    }
    ctx.restore();
  }

  // ── Face cam ─────────────────────────────────────────────────────────

  private drawWebcamOverlay(ctx: Ctx2D, width: number, height: number, webcam: FrameSource, now: number) {
    const { faceFrame, faceLabel } = this.settings;
    const rect = faceFrameRect(faceFrame, width, height);
    const radius = faceFrameRadius(faceFrame, rect);
    // Border/shadow scale with the canvas rather than being fixed pixel
    // values, so a small frame doesn't end up mostly border.
    const borderWidth = Math.max(2, Math.min(rect.w, rect.h) * 0.028);

    this.faceShadow = shadowSprite(this.faceShadow, rect, radius, {
      color: "rgba(0,0,0,0.4)",
      blur: width * 0.0125,
      offsetY: 0,
      fill: "#000",
    });
    ctx.drawImage(this.faceShadow.canvas, this.faceShadow.x, this.faceShadow.y);

    // Warm-up: a webcam's auto-exposure and white balance take a second or
    // two to settle after it turns on (that's the early flicker OBS shows
    // too), so the face cam starts blurred and sharpens as it settles.
    this.webcamShownAt ??= now;
    const warmup = Math.min(1, (now - this.webcamShownAt) / WEBCAM_WARMUP_MS);

    ctx.save();
    roundedRectPath(ctx, rect.x, rect.y, rect.w, rect.h, radius);
    ctx.clip();
    if (warmup < 1) {
      const eased = 1 - (1 - warmup) ** 2;
      ctx.filter = `blur(${(Math.min(rect.w, rect.h) * 0.06 * (1 - eased)).toFixed(1)}px)`;
    }
    drawImageCover(ctx, webcam.image, webcam.width, webcam.height, rect.x, rect.y, rect.w, rect.h);
    ctx.restore();

    ctx.save();
    roundedRectPath(ctx, rect.x, rect.y, rect.w, rect.h, radius);
    ctx.lineWidth = borderWidth;
    ctx.strokeStyle = "#fff";
    ctx.stroke();
    ctx.restore();

    if (faceLabel) drawFaceLabel(ctx, faceLabel, rect, width, height);
  }
}

/** Returns `previous` if it was drawn for the same geometry, otherwise
 * renders a fresh sprite: the rounded rect filled with `fill`, casting the
 * given shadow, on a canvas padded enough to hold the whole blur. */
function shadowSprite(
  previous: ShadowSprite | null,
  rect: FrameRect,
  radius: number,
  shadow: { color: string; blur: number; offsetY: number; fill: string }
): ShadowSprite {
  const key = [rect.x, rect.y, rect.w, rect.h, radius, shadow.blur, shadow.offsetY].map((n) => n.toFixed(1)).join(",");
  if (previous?.key === key) return previous;

  const pad = Math.ceil(shadow.blur * 2 + Math.abs(shadow.offsetY));
  const canvas = makeCanvas(Math.ceil(rect.w) + pad * 2, Math.ceil(rect.h) + pad * 2);
  const ctx = context2d(canvas);
  if (ctx) {
    ctx.shadowColor = shadow.color;
    ctx.shadowBlur = shadow.blur;
    ctx.shadowOffsetY = shadow.offsetY;
    roundedRectPath(ctx, pad, pad, rect.w, rect.h, radius);
    ctx.fillStyle = shadow.fill;
    ctx.fill();
  }
  return { key, canvas, x: rect.x - pad, y: rect.y - pad };
}

/** A pill-shaped name tag straddling the bottom edge of the face cam. */
function drawFaceLabel(ctx: Ctx2D, label: string, rect: FrameRect, width: number, height: number) {
  const fontSize = Math.round(Math.min(44, Math.max(18, Math.min(rect.w, rect.h) * 0.085)));
  ctx.save();
  ctx.font = `600 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const padX = fontSize * 0.75;
  const pillH = fontSize * 1.8;
  const maxTextW = Math.max(rect.w * 1.4, fontSize * 4);
  const text = fitText(ctx, label, maxTextW);
  const pillW = ctx.measureText(text).width + padX * 2;
  const margin = width * 0.008;
  const cx = Math.min(width - margin - pillW / 2, Math.max(margin + pillW / 2, rect.x + rect.w / 2));
  // Centred on the bottom edge, nudged up a touch — but always on canvas.
  const cy = Math.min(height - margin - pillH / 2, rect.y + rect.h - pillH * 0.1);

  roundedRectPath(ctx, cx - pillW / 2, cy - pillH / 2, pillW, pillH, pillH / 2);
  ctx.shadowColor = "rgba(0,0,0,0.3)";
  ctx.shadowBlur = fontSize * 0.5;
  ctx.fillStyle = "rgba(17,17,24,0.82)";
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, cx, cy + fontSize * 0.04);
  ctx.restore();
}

/** Stand-in for the screen share in the setup preview — a muted panel
 * with a label, so the frame reads as "your screen goes here" rather
 * than as a bug. */
function drawScreenPlaceholder(ctx: Ctx2D, x: number, y: number, w: number, h: number) {
  ctx.save();
  ctx.fillStyle = "rgba(255,255,255,0.06)";
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = "rgba(255,255,255,0.72)";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `500 ${Math.round(w * 0.035)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.fillText("Your shared screen appears here", x + w / 2, y + h / 2);
  ctx.restore();
}

/** Leaves a rounded-rect path current so the caller can fill/clip/stroke.
 * At radius = min(w,h)/2 on a square that's already a full circle. */
function roundedRectPath(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function clamp01(n: number) {
  return Math.min(1, Math.max(0, n));
}

/** Draw `source` to cover the target rect (no letterbox bars), first
 * trimming `crop` fractions off each edge of the source. Relies on the
 * caller having clipped to the target rect, since the draw can overflow. */
function drawCoverCropped(
  ctx: Ctx2D,
  source: FrameSource,
  crop: ScreenCrop,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const { width: sw, height: sh } = source;
  if (!sw || !sh) return;

  // Fixed cover-fit scale from the FULL, uncropped source — deliberately
  // NOT recomputed from the cropped dimensions. Deriving it from the
  // shrunken size would couple the axes: trimming only the top/bottom
  // would also zoom (and clip) the left/right. Keeping the scale fixed
  // means a crop only ever removes source pixels.
  const scale = Math.max(w / sw, h / sh);
  const fullDx = x + (w - sw * scale) / 2;
  const fullDy = y + (h - sh * scale) / 2;

  const cropLeftPx = sw * clamp01(crop.left);
  const cropRightPx = sw * clamp01(crop.right);
  const cropTopPx = sh * clamp01(crop.top);
  const cropBottomPx = sh * clamp01(crop.bottom);
  const srcW = Math.max(1, sw - cropLeftPx - cropRightPx);
  const srcH = Math.max(1, sh - cropTopPx - cropBottomPx);

  ctx.drawImage(
    source.image,
    cropLeftPx,
    cropTopPx,
    srcW,
    srcH,
    fullDx + cropLeftPx * scale,
    fullDy + cropTopPx * scale,
    srcW * scale,
    srcH * scale
  );
}

/** Truncates with an ellipsis so the text fits `maxWidth` in ctx's font. */
function fitText(ctx: Ctx2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo)}…`;
}
