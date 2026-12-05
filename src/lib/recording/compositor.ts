// Draws the composited frame — background (gradient / solid colour, see
// background.ts), the screen share inset with rounded corners (with a manual crop so browser chrome/OS
// taskbars can be cut out — we can't reliably auto-detect those), and (if
// enabled) the face-cam overlay — onto a canvas, continuously. canvas.captureStream() (see recorder.ts)
// reads straight off this canvas, so whatever's drawn here is what gets
// recorded.
//
// The draw loop is ticked from a Web Worker, not requestAnimationFrame or
// a main-thread setInterval. Both of those are throttled by the browser
// once the *tab running this recorder* is backgrounded (e.g. the user
// switches tabs mid-recording) — rAF effectively pauses entirely, and a
// main-thread setInterval gets clamped to roughly once a second. Either
// way the canvas stops updating at anything close to real time, which
// showed up as the recorded video lagging further and further behind the
// (separately-piped, unthrottled) mic audio the longer the tab stayed
// backgrounded. A timer running inside a Worker isn't subject to that
// same page-visibility throttling, so it keeps ticking at the real rate
// regardless of which tab is focused — the worker just pings the main
// thread on each tick to run the actual (DOM/canvas-bound) draw call.
//
// The webcam overlay's width/height/corner-rounding/position are
// configurable (see face-frame.ts) — set via setFaceFrame, and
// live-updated as the user adjusts the sliders or nudges it on the
// preview.

import {
  clampBlur,
  DEFAULT_BACKGROUND,
  drawImageCover,
  MAX_BLUR_PX,
  paintBackground,
  type Background,
} from "@/lib/recording/background";
import {
  clampScreenPlacement,
  DEFAULT_SCREEN_PLACEMENT,
  screenRect,
  type ScreenPlacement,
} from "@/lib/recording/layouts";
import {
  DEFAULT_FACE_FRAME,
  faceFrameRadius,
  faceFrameRect,
  type FaceFrame,
  type FrameRect,
} from "@/lib/recording/face-frame";

export interface CompositorOptions {
  width: number;
  height: number;
}

/** Fractions (0–1) of the raw screen-share video to cut off each edge —
 * for trimming out a browser's tab bar / OS taskbar, since there's no
 * reliable way to detect those automatically. */
export interface ScreenCrop {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

const NO_CROP: ScreenCrop = { top: 0, bottom: 0, left: 0, right: 0 };

const TARGET_FPS = 30;
// How long the face cam takes to fade from blurred to sharp when it turns on.
const WEBCAM_WARMUP_MS = 1500;

// Proportion of the canvas's own width, so the corners scale correctly
// regardless of the exact canvas size.
const FRAME_RADIUS = 0.025;

// Deliberately a plain string run inside a Blob-URL worker rather than a
// separate .ts file — that sidesteps needing any bundler-specific worker
// loading config, and it's simple enough (just "tick on an interval") not
// to need real module tooling.
function tickerWorkerSource(intervalMs: number): string {
  return `
    let id = null;
    self.onmessage = (e) => {
      if (e.data === "start") {
        if (id !== null) return;
        id = setInterval(() => self.postMessage("tick"), ${intervalMs});
      } else if (e.data === "stop") {
        if (id !== null) { clearInterval(id); id = null; }
      }
    };
  `;
}

export class Compositor {
  private ctx: CanvasRenderingContext2D;
  private worker: Worker | null = null;
  private workerUrl: string | null = null;
  private fallbackIntervalId: ReturnType<typeof setInterval> | null = null;
  private background: Background = DEFAULT_BACKGROUND;
  private backgroundImage: HTMLImageElement | null = null;
  private backgroundBlur = 0;
  private screenPlacement: ScreenPlacement = DEFAULT_SCREEN_PLACEMENT;
  private faceLabel = "";
  // Static backgrounds (gradient / colour / image, blurred or not) are
  // painted once into this offscreen canvas and just blitted each frame —
  // re-running a full-res blur filter 30 times a second would be wasteful.
  private bgCache: HTMLCanvasElement | null = null;
  private bgDirty = true;
  // Low-res scratch canvas for the blurred-screen background: blurring a
  // tiny copy and scaling it up is far cheaper than blurring at 1080p,
  // and the upscale adds its own softness anyway.
  private blurScratch: HTMLCanvasElement | null = null;
  private screenVideo: HTMLVideoElement | null = null;
  private webcamVideo: HTMLVideoElement | null = null;
  // When the face cam's first frame was drawn (performance.now()), for the
  // warm-up fade below; null until then.
  private webcamShownAt: number | null = null;
  private screenCrop: ScreenCrop = NO_CROP;
  private faceFrame: FaceFrame = DEFAULT_FACE_FRAME;

  constructor(
    private canvas: HTMLCanvasElement,
    options: CompositorOptions
  ) {
    canvas.width = options.width;
    canvas.height = options.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    this.ctx = ctx;
  }

  setBackground(bg: Background) {
    this.background = bg;
    this.bgDirty = true;
  }

  /** The decoded picture for an `image` background (null until loaded). */
  setBackgroundImage(img: HTMLImageElement | null) {
    this.backgroundImage = img;
    this.bgDirty = true;
  }

  /** 0–1; applies to image and blurred-screen backgrounds. */
  setBackgroundBlur(blur: number) {
    this.backgroundBlur = clampBlur(blur);
    this.bgDirty = true;
  }

  /** Size/position/visibility of the screen share (see layouts.ts).
   * Size and position are ignored when the background is `none` — that's
   * always full-bleed. */
  setScreenPlacement(placement: ScreenPlacement) {
    this.screenPlacement = clampScreenPlacement(placement);
  }

  /** Optional name tag drawn on the face cam; empty string for none. */
  setFaceLabel(label: string) {
    this.faceLabel = label.trim();
  }

  setScreenVideo(video: HTMLVideoElement | null) {
    this.screenVideo = video;
  }

  setWebcamVideo(video: HTMLVideoElement | null) {
    this.webcamVideo = video;
    this.webcamShownAt = null;
  }

  /** Width/height/corner-rounding/position of the face-cam overlay — see
   * face-frame.ts. */
  setFaceFrame(frame: FaceFrame) {
    this.faceFrame = frame;
  }

  /** Fractions (0–1) trimmed off each edge of the raw screen video before
   * it's fit into the mockup frame — for cutting out a tab bar/taskbar. */
  setScreenCrop(crop: Partial<ScreenCrop>) {
    this.screenCrop = { ...NO_CROP, ...crop };
  }

  start() {
    if (this.worker || this.fallbackIntervalId !== null) return;
    const intervalMs = 1000 / TARGET_FPS;

    if (typeof Worker === "undefined") {
      // Extremely unlikely for the Chromium browsers this app targets,
      // but fall back to the (throttle-prone) main-thread timer rather
      // than crashing if Workers genuinely aren't available.
      this.fallbackIntervalId = setInterval(() => this.drawFrame(), intervalMs);
      return;
    }

    const blob = new Blob([tickerWorkerSource(intervalMs)], { type: "application/javascript" });
    this.workerUrl = URL.createObjectURL(blob);
    this.worker = new Worker(this.workerUrl);
    this.worker.onmessage = () => this.drawFrame();
    this.worker.postMessage("start");
  }

  stop() {
    if (this.worker) {
      this.worker.postMessage("stop");
      this.worker.terminate();
      this.worker = null;
    }
    if (this.workerUrl) {
      URL.revokeObjectURL(this.workerUrl);
      this.workerUrl = null;
    }
    if (this.fallbackIntervalId !== null) {
      clearInterval(this.fallbackIntervalId);
      this.fallbackIntervalId = null;
    }
  }

  private drawFrame() {
    const { ctx, canvas } = this;
    const { width, height } = canvas;

    ctx.clearRect(0, 0, width, height);

    this.drawBackground(width, height);

    this.drawScreenFrame(width, height);
    this.drawWebcamOverlay(width, height);
  }

  private blurPx(width: number): number {
    return this.backgroundBlur * MAX_BLUR_PX * (width / 1920);
  }

  private drawBackground(width: number, height: number) {
    const { ctx } = this;

    if (this.background.type === "screen" && this.screenVideo && this.screenVideo.readyState >= 2) {
      this.drawBlurredScreen(width, height);
      return;
    }

    if (!this.bgCache) {
      this.bgCache = document.createElement("canvas");
      this.bgDirty = true;
    }
    if (this.bgDirty || this.bgCache.width !== width || this.bgCache.height !== height) {
      this.bgCache.width = width;
      this.bgCache.height = height;
      const cacheCtx = this.bgCache.getContext("2d");
      if (cacheCtx) {
        paintBackground(cacheCtx, this.background, width, height, this.backgroundImage, this.blurPx(width));
      }
      this.bgDirty = false;
    }
    ctx.drawImage(this.bgCache, 0, 0);
  }

  /** The shared screen itself, zoomed to cover the canvas and blurred. */
  private drawBlurredScreen(width: number, height: number) {
    const video = this.screenVideo;
    if (!video) return;
    const SCRATCH_W = 320;
    const SCRATCH_H = Math.round((SCRATCH_W * height) / width);
    if (!this.blurScratch) this.blurScratch = document.createElement("canvas");
    const scratch = this.blurScratch;
    if (scratch.width !== SCRATCH_W || scratch.height !== SCRATCH_H) {
      scratch.width = SCRATCH_W;
      scratch.height = SCRATCH_H;
    }
    const sctx = scratch.getContext("2d");
    if (!sctx) return;
    // Always at least a little blur — an unblurred mirror of the screen
    // behind the screen would just look like a rendering glitch.
    const blur = Math.max(1.5, (this.backgroundBlur * MAX_BLUR_PX * SCRATCH_W) / 1920);
    const pad = blur * 2;
    sctx.save();
    sctx.filter = `blur(${blur}px)`;
    drawImageCover(sctx, video, video.videoWidth, video.videoHeight, -pad, -pad, SCRATCH_W + pad * 2, SCRATCH_H + pad * 2);
    sctx.restore();

    const { ctx } = this;
    ctx.save();
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(scratch, 0, 0, width, height);
    // Slight darkening so the real screen on top stands out.
    ctx.fillStyle = "rgba(0,0,0,0.18)";
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  /** Just the screen-share, scaled down from the canvas edges (so the
   * background shows around it) with rounded corners and a soft shadow —
   * or full-bleed, square-cornered and shadowless with no background. */
  private drawScreenFrame(width: number, height: number) {
    const { ctx } = this;
    if (!this.screenPlacement.visible) return;

    const placement =
      this.background.type === "none" ? { ...this.screenPlacement, scale: 1, x: 0.5, y: 0.5 } : this.screenPlacement;
    const fullBleed = placement.scale >= 0.999;
    const { x: frameX, y: frameY, w: frameW, h: frameH } = screenRect(placement, width, height);
    const radius = fullBleed ? 0 : width * FRAME_RADIUS;

    // Soft shadow behind the frame (nothing to cast it on when full-bleed).
    if (!fullBleed) {
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.35)";
      ctx.shadowBlur = width * 0.018;
      ctx.shadowOffsetY = height * 0.01;
      roundedRectPath(ctx, frameX, frameY, frameW, frameH, radius);
      ctx.fillStyle = "#111";
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    roundedRectPath(ctx, frameX, frameY, frameW, frameH, radius);
    ctx.clip();
    ctx.fillStyle = "#111";
    ctx.fillRect(frameX, frameY, frameW, frameH);
    if (this.screenVideo) {
      if (this.screenVideo.readyState >= 2) {
        // Cover-fit, not contain — fills the frame completely (cropping any
        // excess) so there's never a black letterbox/pillarbox bar showing
        // when the shared screen's aspect ratio doesn't exactly match.
        drawCoverCropped(ctx, this.screenVideo, this.screenCrop, frameX, frameY, frameW, frameH);
      }
      // A screen video that's attached but not yet decodable just leaves
      // the black fill above — deliberately NOT the placeholder, which
      // would otherwise flash into a recording on a momentary stall.
    } else {
      // Nothing shared at all — the setup-stage preview, where the point
      // is to show what the background and face frame will look like
      // before committing to a screen share.
      drawScreenPlaceholder(ctx, frameX, frameY, frameW, frameH);
    }
    ctx.restore();
  }

  private drawWebcamOverlay(width: number, height: number) {
    if (!this.webcamVideo || this.webcamVideo.readyState < 2) return;
    const { ctx } = this;

    const rect = faceFrameRect(this.faceFrame, width, height);
    const radius = faceFrameRadius(this.faceFrame, rect);
    // Border/shadow scale with the canvas rather than being fixed pixel
    // values, so a small frame doesn't end up mostly border.
    const borderWidth = Math.max(2, Math.min(rect.w, rect.h) * 0.028);

    // Shadow pass — filled behind the frame so the blur has something to
    // fall off, rather than shadowing the video draw itself.
    ctx.save();
    faceFramePath(ctx, rect, radius);
    ctx.shadowColor = "rgba(0,0,0,0.4)";
    ctx.shadowBlur = width * 0.0125;
    ctx.fillStyle = "#000";
    ctx.fill();
    ctx.restore();

    // Warm-up: a webcam's auto-exposure and white balance take a second or
    // two to settle after it turns on (that's the early flicker OBS shows
    // too), so the face cam starts blurred and sharpens as it settles.
    const now = performance.now();
    this.webcamShownAt ??= now;
    const warmup = Math.min(1, (now - this.webcamShownAt) / WEBCAM_WARMUP_MS);

    ctx.save();
    faceFramePath(ctx, rect, radius);
    ctx.clip();
    if (warmup < 1) {
      const eased = 1 - (1 - warmup) ** 2;
      ctx.filter = `blur(${(Math.min(rect.w, rect.h) * 0.06 * (1 - eased)).toFixed(1)}px)`;
    }
    drawCover(ctx, this.webcamVideo, rect.x, rect.y, rect.w, rect.h);
    ctx.restore();

    ctx.save();
    faceFramePath(ctx, rect, radius);
    ctx.lineWidth = borderWidth;
    ctx.strokeStyle = "#fff";
    ctx.stroke();
    ctx.restore();

    if (this.faceLabel) this.drawFaceLabel(rect, width, height);
  }

  /** A pill-shaped name tag straddling the bottom edge of the face cam. */
  private drawFaceLabel(rect: FrameRect, width: number, height: number) {
    const { ctx } = this;
    const fontSize = Math.round(Math.min(44, Math.max(18, Math.min(rect.w, rect.h) * 0.085)));
    ctx.save();
    ctx.font = `600 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    const padX = fontSize * 0.75;
    const pillH = fontSize * 1.8;
    const maxTextW = Math.max(rect.w * 1.4, fontSize * 4);
    const text = fitText(ctx, this.faceLabel, maxTextW);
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
}

/** The face frame's outline. Just a rounded rect at whatever radius the
 * frame calls for — at radius = min(w,h)/2 on an equal-width/height
 * frame that's already a full circle (four quarter-circle corners
 * meeting in the middle of each side), so there's no need for a separate
 * ellipse path. Leaves the path current so the caller can fill/clip/stroke. */
function faceFramePath(ctx: CanvasRenderingContext2D, rect: FrameRect, radius: number) {
  roundedRectPath(ctx, rect.x, rect.y, rect.w, rect.h, radius);
}

/** Stand-in for the screen share in the setup preview — a muted panel
 * with a label, so the frame reads as "your screen goes here" rather
 * than as a bug. */
function drawScreenPlaceholder(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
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

function roundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

type Drawable = HTMLImageElement | HTMLVideoElement;

function sourceSize(source: Drawable): { w: number; h: number } {
  if (source instanceof HTMLVideoElement) {
    return { w: source.videoWidth, h: source.videoHeight };
  }
  return { w: source.naturalWidth, h: source.naturalHeight };
}

/** Draw `source` to cover the target rect (cropping overflow) — like CSS `background-size: cover`. */
function drawCover(ctx: CanvasRenderingContext2D, source: Drawable, x: number, y: number, w: number, h: number) {
  const { w: sw, h: sh } = sourceSize(source);
  if (!sw || !sh) return;
  const scale = Math.max(w / sw, h / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  ctx.drawImage(source, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

/** Draw `source` to cover the target rect (cropping overflow, no black
 * letterbox/pillarbox bars), first trimming `crop` fractions off each
 * edge of the source — like CSS `background-size: cover` plus a manual
 * crop. Relies on the caller having already clipped the canvas to the
 * target rect, since the scaled draw can extend past it. */
function drawCoverCropped(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement,
  crop: ScreenCrop,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const sw = source.videoWidth;
  const sh = source.videoHeight;
  if (!sw || !sh) return;

  // Fixed cover-fit scale from the FULL, uncropped source — deliberately
  // NOT recomputed from the cropped dimensions below. Deriving scale from
  // the shrunken srcW/srcH would couple the two axes: trimming only the
  // top/bottom raises h/srcH, which raises scale for width too, causing
  // an unrequested zoom that also clips the left/right edges (and
  // symmetrically for a left/right-only crop). Keeping scale fixed means
  // a crop only ever removes source pixels — it never re-zooms the rest.
  const scale = Math.max(w / sw, h / sh);
  const fullDw = sw * scale;
  const fullDh = sh * scale;
  const fullDx = x + (w - fullDw) / 2;
  const fullDy = y + (h - fullDh) / 2;

  const cropLeftPx = sw * clamp01(crop.left);
  const cropRightPx = sw * clamp01(crop.right);
  const cropTopPx = sh * clamp01(crop.top);
  const cropBottomPx = sh * clamp01(crop.bottom);
  const srcW = Math.max(1, sw - cropLeftPx - cropRightPx);
  const srcH = Math.max(1, sh - cropTopPx - cropBottomPx);

  ctx.drawImage(
    source,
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
function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

function clamp01(n: number): number {
  return Math.min(0.9, Math.max(0, n));
}
