"use client";

// Shared mechanics behind the recorder page (and the unrouted _try page) —
// scene setup (background, layout/screen placement, face frame + label,
// all client-side), camera/mic + screen capture, compositor wiring,
// cam/mic toggles, crop state, countdown, pause/resume/stop, and
// wall-clock duration tracking. Pages differ only in what happens before
// a recording is allowed to start and after it stops — both handled via
// the options below and the returned `recordingBlob` /
// `finalDurationSeconds`, letting each page own its own "stopped" UI.
//
// The compositor is created once, on mount, and lives for the whole
// session. Camera + mic are requested straight away too (see capture.ts),
// so during setup the preview shows the chosen background, the user's
// live face cam in its frame, and a "your screen goes here" placeholder.
// The screen itself can only be requested from a click (browsers require
// a user gesture for getDisplayMedia) — "Share screen" attaches it to the
// already-running compositor. Camera + mic stay live between recordings;
// only the screen share is released when a recording ends.

import { useEffect, useRef, useState } from "react";

import {
  clampBlur,
  DEFAULT_BACKGROUND,
  loadBackground,
  loadBackgroundBlur,
  saveBackground,
  saveBackgroundBlur,
  type Background,
} from "@/lib/recording/background";
import {
  devicesSupported,
  getCameraAndMic,
  startScreenShare,
  stopStream,
  streamFrameRate,
} from "@/lib/recording/capture";
import {
  acquireCompositor,
  releaseCompositor,
  type RecorderHandle,
  type SceneCompositor,
  type ScreenCrop,
} from "@/lib/recording/compositor";
import {
  clampFaceFramePosition,
  DEFAULT_FACE_FRAME,
  loadFaceFrame,
  saveFaceFrame,
  type FaceFrame,
} from "@/lib/recording/face-frame";
import { getImageUrl } from "@/lib/recording/image-store";
import {
  clampScreenPlacement,
  DEFAULT_SCREEN_PLACEMENT,
  FACE_LABEL_MAX_LENGTH,
  loadFaceLabel,
  loadScreenPlacement,
  saveFaceLabel,
  saveScreenPlacement,
  type LayoutPreset,
  type ScreenPlacement,
} from "@/lib/recording/layouts";

// Internal render resolution for the composited canvas — fixed regardless
// of the actual screen resolution being shared (see compositor.ts). 16:9
// — standard widescreen, plays natively everywhere (YouTube etc).
export const CANVAS_WIDTH = 1920;
export const CANVAS_HEIGHT = 1080;
export const CANVAS_ASPECT = `${CANVAS_WIDTH}/${CANVAS_HEIGHT}`;

export type Stage = "setup" | "live" | "countdown" | "recording" | "paused" | "stopped";

/** Camera/mic permission state. "requesting" covers the browser prompt
 * being open; "blocked" means neither device could be opened. */
export type DeviceStatus = "requesting" | "ready" | "blocked" | "unsupported";

/** Everything known about a finished recording, handed to `onStopped`. */
export interface RecordingSummary {
  /** Wall-clock recorded length, excluding paused time. */
  durationSeconds: number;
  pausedSeconds: number;
  fileExtension: "mp4" | "webm";
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  background: Background;
  /** Fraction of the canvas the screen share filled (1 with no
   * background, 0 for a camera-only layout). */
  screenScale: number;
  /** True if the camera was on at any point while recording. */
  usedWebcam: boolean;
  /** True if the mic was on at any point while recording. */
  usedMic: boolean;
  /** The face-cam frame at stop time; null when the webcam wasn't used. */
  faceFrame: FaceFrame | null;
  crop: ScreenCrop;
}

export interface UseScreenRecordingOptions {
  /** Auto-stops once elapsedSeconds reaches this. Omit for no cap. */
  maxSeconds?: number;
  /** Called once when that cap is actually hit, right before stopping. */
  onCapReached?: () => void;
  /** Awaited right before the recorder actually starts (post-countdown).
   * Return false to abort — the hook releases the screen share itself and
   * calls onRecordingBlocked, so callers don't have to duplicate that. */
  onBeforeRecordingStart?: () => Promise<boolean>;
  onRecordingBlocked?: () => void;
  /** Called once a finished recording's blob is ready (right when
   * `recordingBlob`/`finalDurationSeconds` are set). */
  onStopped?: (blob: Blob, summary: RecordingSummary) => void;
}

export function useScreenRecording(options: UseScreenRecordingOptions = {}) {
  const { maxSeconds, onCapReached, onBeforeRecordingStart, onRecordingBlocked, onStopped } = options;

  const [stage, setStage] = useState<Stage>("setup");
  // Scene settings — all restored from localStorage on mount.
  const [background, setBackgroundState] = useState<Background>(DEFAULT_BACKGROUND);
  const [backgroundBlur, setBackgroundBlurState] = useState(0);
  const [screenPlacement, setScreenPlacementState] = useState<ScreenPlacement>(DEFAULT_SCREEN_PLACEMENT);
  const [faceFrame, setFaceFrameState] = useState<FaceFrame>(DEFAULT_FACE_FRAME);
  const [faceLabel, setFaceLabelState] = useState("");
  // Devices.
  const [deviceStatus, setDeviceStatus] = useState<DeviceStatus>("requesting");
  const [camOn, setCamOn] = useState(true);
  const [micOn, setMicOn] = useState(true);
  const [camAvailable, setCamAvailable] = useState(false);
  const [micAvailable, setMicAvailable] = useState(false);
  /** Exposed for the mic level meter. */
  const [micStream, setMicStream] = useState<MediaStream | null>(null);
  // How much of each edge of the raw screen-share to cut off — for
  // trimming out a browser tab bar or OS taskbar, which we can't reliably
  // detect automatically. Fractions of the video, 0–0.3 (30%).
  const [cropTop, setCropTop] = useState(0);
  const [cropBottom, setCropBottom] = useState(0);
  const [cropLeft, setCropLeft] = useState(0);
  const [cropRight, setCropRight] = useState(0);
  const [countdown, setCountdown] = useState(3);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [recordingBlob, setRecordingBlob] = useState<Blob | null>(null);
  const [finalDurationSeconds, setFinalDurationSeconds] = useState(0);
  const [fileExtension, setFileExtension] = useState<"mp4" | "webm">("webm");

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const screenVideoRef = useRef<HTMLVideoElement>(null);
  const webcamVideoRef = useRef<HTMLVideoElement>(null);
  const compositorRef = useRef<SceneCompositor | null>(null);
  const recorderRef = useRef<RecorderHandle | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const webcamStreamRef = useRef<MediaStream | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stoppingRef = useRef(false);
  // Guards async device requests against unmount (and React StrictMode's
  // dev-only mount → unmount → mount) and against overlapping requests:
  // a result that arrives for a stale request is stopped, not attached.
  const mountedRef = useRef(false);
  const deviceRequestRef = useRef(0);
  // Wall-clock bookkeeping for the *saved* duration — deliberately not
  // derived from the elapsedSeconds display counter above, since that's
  // driven by a plain setInterval and is itself subject to background-tab
  // throttling (see compositor.ts). Date.now() isn't affected by that.
  const recordStartRef = useRef<number | null>(null);
  const pausedMsRef = useRef(0);
  const pauseStartedRef = useRef<number | null>(null);
  // Whether cam/mic were on at any point during the current recording.
  const usedWebcamRef = useRef(false);
  const usedMicRef = useRef(false);
  // Latest settings + callback, for handlers whose closures can be stale:
  // handleStop runs from the screen track's "ended" listener, and the
  // device request resolves long after the render that started it.
  const latestRef = useRef({
    background: DEFAULT_BACKGROUND as Background,
    screenPlacement: DEFAULT_SCREEN_PLACEMENT,
    camOn: true,
    micOn: true,
    faceFrame: DEFAULT_FACE_FRAME,
    crop: { top: 0, bottom: 0, left: 0, right: 0 } as ScreenCrop,
    onStopped,
  });
  useEffect(() => {
    latestRef.current = {
      background,
      screenPlacement,
      camOn,
      micOn,
      faceFrame,
      crop: { top: cropTop, bottom: cropBottom, left: cropLeft, right: cropRight },
      onStopped,
    };
  });

  // One compositor for the whole session, built as soon as the canvas is
  // mounted. Declared before the effects that push settings into it so
  // those land on first render too.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // The canvas size must be set before acquireCompositor: on the worker
    // path the canvas is handed off and can't be resized from here after.
    try {
      if (canvas.width !== CANVAS_WIDTH) canvas.width = CANVAS_WIDTH;
      if (canvas.height !== CANVAS_HEIGHT) canvas.height = CANVAS_HEIGHT;
    } catch {
      // Already handed to the worker (a StrictMode remount) — sized then.
    }
    const compositor = acquireCompositor(canvas);
    compositor.start();
    compositorRef.current = compositor;
    return () => {
      releaseCompositor(canvas);
      compositorRef.current = null;
    };
  }, []);

  // Push each setting into the compositor as it changes, so every control
  // updates the preview live.
  useEffect(() => {
    compositorRef.current?.update({ screenCrop: { top: cropTop, bottom: cropBottom, left: cropLeft, right: cropRight } });
  }, [cropTop, cropBottom, cropLeft, cropRight]);

  useEffect(() => {
    compositorRef.current?.update({ faceFrame });
  }, [faceFrame]);

  useEffect(() => {
    compositorRef.current?.update({ faceLabel });
  }, [faceLabel]);

  useEffect(() => {
    compositorRef.current?.update({ screenPlacement });
  }, [screenPlacement]);

  useEffect(() => {
    compositorRef.current?.update({ backgroundBlur });
  }, [backgroundBlur]);

  // The background itself, plus — for an uploaded image — loading the
  // picture out of IndexedDB and handing it over once decoded. A stale
  // load (the user already picked something else) is ignored.
  useEffect(() => {
    const compositor = compositorRef.current;
    compositor?.update({ background });
    compositor?.setBackgroundImage(null);
    if (background.type !== "image") return;
    let cancelled = false;
    void (async () => {
      const url = await getImageUrl(background.imageId);
      if (cancelled) return;
      if (!url) {
        // Deleted from another tab, or storage was cleared.
        setBackgroundState(DEFAULT_BACKGROUND);
        return;
      }
      const img = new window.Image();
      img.src = url;
      try {
        await img.decode();
      } catch {
        return;
      }
      if (!cancelled) compositorRef.current?.setBackgroundImage(img);
    })();
    return () => {
      cancelled = true;
    };
  }, [background]);

  // Restore saved settings after mount rather than in a useState
  // initialiser: localStorage doesn't exist during SSR, and seeding it
  // lazily on the client only would make the server and client markup
  // disagree on the controls' rendered values.
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    setFaceFrameState(clampFaceFramePosition(loadFaceFrame()));
    setBackgroundState(loadBackground());
    setBackgroundBlurState(loadBackgroundBlur());
    setScreenPlacementState(loadScreenPlacement());
    setFaceLabelState(loadFaceLabel());
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  // Ask for camera + mic as soon as the page loads, and release
  // everything if the page unmounts mid-session.
  useEffect(() => {
    mountedRef.current = true;
    void requestDevices();
    return () => {
      mountedRef.current = false;
      stopStream(screenStreamRef.current);
      stopStream(webcamStreamRef.current);
      stopStream(micStreamRef.current);
      screenStreamRef.current = null;
      webcamStreamRef.current = null;
      micStreamRef.current = null;
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, []);

  /** Opens camera + mic (re-requesting replaces any existing streams) and
   * attaches the camera to the compositor so it's live in the preview. */
  async function requestDevices() {
    if (!devicesSupported()) {
      setDeviceStatus("unsupported");
      return;
    }
    const requestId = ++deviceRequestRef.current;
    setDeviceStatus("requesting");
    const { webcamStream, micStream } = await getCameraAndMic();

    if (!mountedRef.current || requestId !== deviceRequestRef.current) {
      stopStream(webcamStream);
      stopStream(micStream);
      return;
    }

    stopStream(webcamStreamRef.current);
    stopStream(micStreamRef.current);
    webcamStreamRef.current = webcamStream;
    micStreamRef.current = micStream;
    setMicStream(micStream);
    setCamAvailable(webcamStream !== null);
    setMicAvailable(micStream !== null);
    setDeviceStatus(webcamStream || micStream ? "ready" : "blocked");

    const { camOn: wantCam, micOn: wantMic } = latestRef.current;
    webcamStream?.getVideoTracks().forEach((t) => (t.enabled = wantCam));
    micStream?.getAudioTracks().forEach((t) => (t.enabled = wantMic));

    const compositor = compositorRef.current;
    compositor?.setMic(micStream);
    // Tick at the camera's own rate, so each camera frame is drawn once.
    compositor?.setFrameRate(streamFrameRate(webcamStream));
    const video = webcamVideoRef.current;
    // Only the main-thread fallback draws from the <video>; the worker
    // path reads the stream itself, so the element can stay idle.
    if (webcamStream && video && compositor?.usesVideoElements) {
      video.srcObject = webcamStream;
      try {
        await video.play();
      } catch {
        // Autoplay of a muted <video> is always allowed; ignore the rare
        // interrupted-play rejection.
      }
    }
    compositorRef.current?.setWebcam(video, webcamStream, wantCam);
  }

  // ── Scene setters (each one persists) ──────────────────────────────

  function setBackground(next: Background) {
    setBackgroundState(next);
    saveBackground(next);
  }

  function setBackgroundBlur(next: number) {
    const clamped = clampBlur(next);
    setBackgroundBlurState(clamped);
    saveBackgroundBlur(clamped);
  }

  function setScreenPlacement(next: ScreenPlacement) {
    const clamped = clampScreenPlacement(next);
    setScreenPlacementState(clamped);
    saveScreenPlacement(clamped);
  }

  /** Updates the face frame and persists it, keeping it fully on-canvas. */
  function setFaceFrame(next: FaceFrame) {
    const clamped = clampFaceFramePosition(next);
    setFaceFrameState(clamped);
    saveFaceFrame(clamped);
  }

  function setFaceLabel(next: string) {
    const trimmed = next.slice(0, FACE_LABEL_MAX_LENGTH);
    setFaceLabelState(trimmed);
    saveFaceLabel(trimmed);
  }

  /** One-click layout: screen placement + face frame + camera on/off. */
  function applyLayout(layout: LayoutPreset) {
    setScreenPlacement(layout.screen);
    setFaceFrame(layout.faceFrame);
    if (layout.camera !== camOn) setCam(layout.camera);
  }

  // ── Devices ────────────────────────────────────────────────────────

  function setCam(next: boolean) {
    // Without a stream there's nothing to show either way; still record
    // the preference so it applies once the camera is granted.
    webcamStreamRef.current?.getVideoTracks().forEach((t) => (t.enabled = next));
    // Removes (or restores) the overlay itself, not just freezing/blacking
    // it out — an off camera means no frame drawn at all.
    compositorRef.current?.setWebcam(webcamVideoRef.current, webcamStreamRef.current, next);
    if (next && (stage === "recording" || stage === "paused")) usedWebcamRef.current = true;
    setCamOn(next);
  }

  function toggleCam() {
    setCam(!camOn);
  }

  function toggleMic() {
    const next = !micOn;
    micStreamRef.current?.getAudioTracks().forEach((t) => (t.enabled = next));
    if (next && (stage === "recording" || stage === "paused")) usedMicRef.current = true;
    setMicOn(next);
  }

  /** Detaches the screen share, leaving camera + mic running and the
   * compositor falling back to the setup preview's screen placeholder. */
  function releaseScreen() {
    stopStream(screenStreamRef.current);
    screenStreamRef.current = null;
    if (screenVideoRef.current) screenVideoRef.current.srcObject = null;
    compositorRef.current?.setScreen(null, null);
  }

  async function handleShareScreen() {
    setError(null);
    try {
      // Must run straight from the click — anything awaited before this
      // can use up the user gesture getDisplayMedia needs.
      const screenStream = await startScreenShare();
      screenStreamRef.current = screenStream;

      if (screenVideoRef.current && compositorRef.current?.usesVideoElements) {
        screenVideoRef.current.srcObject = screenStream;
        await screenVideoRef.current.play();
      }

      // If the user stops sharing via the browser's own "Stop sharing" bar.
      screenStream.getVideoTracks()[0]?.addEventListener("ended", () => {
        if (screenStreamRef.current !== screenStream) return;
        if (recorderRef.current) void handleStop();
        else handleCancelLive();
      });

      compositorRef.current?.setScreen(screenVideoRef.current, screenStream);
      compositorRef.current?.start();
      setStage("live");

      // Camera/mic were blocked or dismissed earlier — try once more now
      // the user has clearly engaged (a no-op prompt-wise if still denied).
      if (deviceStatus === "blocked") void requestDevices();
    } catch (err) {
      if (err instanceof DOMException && err.name === "NotAllowedError") return; // picker cancelled
      setError(err instanceof Error ? err.message : "Couldn't start the screen share");
    }
  }

  /** Backs out of the "live" preview (screen shared, not recording yet)
   * back to setup — e.g. to share a different window. */
  function handleCancelLive() {
    releaseScreen();
    setStage("setup");
  }

  function handleBeginCountdown() {
    setCountdown(3);
    setStage("countdown");
  }

  async function beginRecording() {
    const compositor = compositorRef.current;
    if (!compositor) return;

    if (onBeforeRecordingStart) {
      const allowed = await onBeforeRecordingStart();
      if (!allowed) {
        releaseScreen();
        setStage("setup");
        onRecordingBlocked?.();
        return;
      }
    }

    let recorder: RecorderHandle;
    try {
      recorder = await compositor.startRecording();
    } catch (err) {
      setError(err instanceof Error ? `Couldn't start recording: ${err.message}` : "Couldn't start recording");
      setStage("live");
      return;
    }
    setFileExtension(recorder.fileExtension);
    recorderRef.current = recorder;
    recordStartRef.current = Date.now();
    pausedMsRef.current = 0;
    pauseStartedRef.current = null;
    usedWebcamRef.current = camOn && camAvailable;
    usedMicRef.current = micOn && micAvailable;
    setElapsedSeconds(0);
    timerRef.current = setInterval(() => setElapsedSeconds((s) => s + 1), 1000);
    setStage("recording");
  }

  useEffect(() => {
    if (stage !== "countdown") return;
    if (countdown <= 0) {
      // react-hooks/set-state-in-effect flags this because beginRecording
      // itself sets state — but it only ever runs once, in response to
      // the user-initiated countdown finishing, never during a render pass.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      void beginRecording();
      return;
    }
    const t = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, countdown]);

  // Auto-stop once a configured cap is hit.
  useEffect(() => {
    if (stage !== "recording" || maxSeconds === undefined) return;
    if (elapsedSeconds >= maxSeconds) {
      onCapReached?.();
      void handleStop();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, elapsedSeconds, maxSeconds]);

  function handlePause() {
    recorderRef.current?.pause();
    if (timerRef.current) clearInterval(timerRef.current);
    pauseStartedRef.current = Date.now();
    setStage("paused");
  }

  function handleResume() {
    recorderRef.current?.resume();
    if (pauseStartedRef.current !== null) {
      pausedMsRef.current += Date.now() - pauseStartedRef.current;
      pauseStartedRef.current = null;
    }
    timerRef.current = setInterval(() => setElapsedSeconds((s) => s + 1), 1000);
    setStage("recording");
  }

  async function handleStop() {
    if (stoppingRef.current) return;
    stoppingRef.current = true;

    if (timerRef.current) clearInterval(timerRef.current);
    compositorRef.current?.stop();

    // Wall-clock duration (see the refs' comment above).
    let pausedMs = pausedMsRef.current;
    if (pauseStartedRef.current !== null) {
      pausedMs += Date.now() - pauseStartedRef.current;
      pauseStartedRef.current = null;
    }
    const durationMs = recordStartRef.current ? Date.now() - recordStartRef.current - pausedMs : elapsedSeconds * 1000;
    const durationSeconds = Math.max(0, Math.round(durationMs / 1000));
    setFinalDurationSeconds(durationSeconds);
    const fileExt = recorderRef.current?.fileExtension ?? "webm";

    let blob: Blob | null = null;
    try {
      blob = recorderRef.current ? await recorderRef.current.stop() : null;
    } catch (err) {
      setError(err instanceof Error ? `The recording couldn't be saved: ${err.message}` : "The recording couldn't be saved");
    }
    recorderRef.current = null;

    // Only now that the recorder has flushed — releasing the screen any
    // earlier would let the setup placeholder be drawn into the canvas
    // (and so into the tail of the recording) while it was still reading.
    releaseScreen();
    compositorRef.current?.start();

    stoppingRef.current = false;

    if (blob) {
      setRecordingBlob(blob);
      const latest = latestRef.current;
      latest.onStopped?.(blob, {
        durationSeconds,
        pausedSeconds: Math.round(pausedMs / 1000),
        fileExtension: fileExt,
        mimeType: blob.type,
        sizeBytes: blob.size,
        width: CANVAS_WIDTH,
        height: CANVAS_HEIGHT,
        background: latest.background,
        screenScale: !latest.screenPlacement.visible
          ? 0
          : latest.background.type === "none"
            ? 1
            : latest.screenPlacement.scale,
        usedWebcam: usedWebcamRef.current,
        usedMic: usedMicRef.current,
        faceFrame: usedWebcamRef.current ? latest.faceFrame : null,
        crop: latest.crop,
      });
      setStage("stopped");
    } else {
      setStage("setup");
    }
  }

  /** Back to a clean slate for another recording. Callers with their own
   * extra "stopped"-stage state should clear that themselves too. */
  function resetToSetup() {
    setRecordingBlob(null);
    setElapsedSeconds(0);
    setFinalDurationSeconds(0);
    setStage("setup");
  }

  return {
    stage,
    // scene
    background,
    setBackground,
    backgroundBlur,
    setBackgroundBlur,
    screenPlacement,
    setScreenPlacement,
    faceFrame,
    setFaceFrame,
    faceLabel,
    setFaceLabel,
    applyLayout,
    // devices
    deviceStatus,
    requestDevices,
    camOn,
    micOn,
    camAvailable,
    micAvailable,
    micStream,
    toggleCam,
    toggleMic,
    // crop
    cropTop,
    setCropTop,
    cropBottom,
    setCropBottom,
    cropLeft,
    setCropLeft,
    cropRight,
    setCropRight,
    // recording
    countdown,
    elapsedSeconds,
    error,
    setError,
    recordingBlob,
    finalDurationSeconds,
    fileExtension,
    canvasRef,
    screenVideoRef,
    webcamVideoRef,
    handleShareScreen,
    handleBeginCountdown,
    handleCancelLive,
    handlePause,
    handleResume,
    handleStop,
    resetToSetup,
  };
}
