"use client";

import { Download, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { CapturePreview } from "@/components/recording/capture-preview";
import { CustomizePanel } from "@/components/recording/customize-panel";
import { LayoutPicker } from "@/components/recording/layout-picker";
import { RecordingControls } from "@/components/recording/recording-controls";
import { RecordingsBadge } from "@/components/recordings-badge";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { recordingsApi } from "@/lib/api";
import { PRODUCT_NAME } from "@/lib/constants";
import { getDeviceId } from "@/lib/device-id";
import { useScreenRecording } from "@/lib/recording/use-screen-recording";

// This is the whole product now: land, record, download — no account, no
// dashboard, no marketing pitch. This page is what used to be /record,
// ported to the root and stripped of its auth gate. See
// lib/recording/use-screen-recording.ts for the shared capture/compositor/
// recorder mechanics; this page owns only the "stopped" panel and the
// fire-and-forget recording-metadata log (see recordingsApi.create /
// src/app/api/v1/recordings/route.ts — nothing here is ever blocked by it).

/** `recording-20260822-143052.webm` — sortable and collision-resistant
 * enough for a locally-downloaded file, no title prompt needed. */
function buildTimestampFilename(ext: string) {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `recording-${stamp}.${ext}`;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function Home() {
  const [downloadedFilename, setDownloadedFilename] = useState<string | null>(null);
  // Playback preview for the "stopped" panel — an object URL onto the
  // finished blob, same pattern as _try/page.tsx's watch-only flow. Kept
  // in a ref alongside the state so cleanup (unmount/discard) can revoke
  // the latest URL without stale-closure issues.
  const videoUrlRef = useRef<string | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);

  const rec = useScreenRecording({
    // Downloads the instant a recording is ready, timestamp-named — no
    // title prompt, no extra click. Then logs the recording's metadata
    // against this device (fire-and-forget, never able to block or delay
    // the download above).
    onStopped: (blob, summary) => {
      const filename = buildTimestampFilename(summary.fileExtension);
      downloadBlob(blob, filename);
      setDownloadedFilename(filename);
      void recordingsApi
        .create({
          deviceId: getDeviceId(),
          durationSeconds: summary.durationSeconds,
          pausedSeconds: summary.pausedSeconds,
          background: summary.background,
          screenScale: summary.screenScale,
          format: summary.fileExtension,
          mimeType: summary.mimeType || null,
          sizeBytes: summary.sizeBytes,
          width: summary.width,
          height: summary.height,
          includeWebcam: summary.usedWebcam,
          includeMic: summary.usedMic,
          faceFrame: summary.faceFrame,
          crop: summary.crop,
        })
        .catch(() => {});

      const url = URL.createObjectURL(blob);
      videoUrlRef.current = url;
      setVideoUrl(url);
    },
  });

  // Revoke the object URL whenever it's replaced or the page unmounts.
  useEffect(() => {
    return () => {
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    };
  }, []);

  const {
    stage,
    faceFrame,
    setFaceFrame,
    camOn,
    camAvailable,
    deviceStatus,
    countdown,
    error,
    recordingBlob,
    canvasRef,
    screenVideoRef,
    webcamVideoRef,
    resetToSetup,
  } = rec;

  function handleDownloadAgain() {
    if (!recordingBlob || !downloadedFilename) return;
    downloadBlob(recordingBlob, downloadedFilename);
  }

  function handleDiscard() {
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    videoUrlRef.current = null;
    setVideoUrl(null);
    resetToSetup();
    setDownloadedFilename(null);
  }

  const customizing = stage === "setup" || stage === "live";
  const recordingNow = stage === "recording" || stage === "paused";
  // The frame editor shows wherever the face cam will be drawn — including
  // while the permission prompt is still open, so the frame can be placed
  // straight away. Its stand-in fill shows until the camera is actually live.
  const showFaceFrame = camOn && (camAvailable || deviceStatus === "requesting");
  const cameraLive = camAvailable && deviceStatus === "ready";

  return (
    <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 p-4 sm:p-6">
      <header className="flex items-center justify-between gap-4">
        <Link href="/" className="font-heading text-lg font-semibold tracking-tight">
          {PRODUCT_NAME}
        </Link>
        <RecordingsBadge />
      </header>

      {stage === "setup" && (
        <div className="space-y-1">
          <h1 className="font-heading text-2xl font-semibold tracking-tight sm:text-3xl">
            Record beautiful videos, right in your browser.
          </h1>
          <p className="text-sm text-muted-foreground">
            Set up your scene, share your screen, hit record — your video downloads straight to your computer. No
            sign-up, nothing ever uploaded.
          </p>
        </div>
      )}

      {error && <Alert>{error}</Alert>}

      {/* Hidden video elements feeding the compositor — not display:none so
          the browser keeps decoding frames from them reliably. */}
      <video ref={screenVideoRef} muted playsInline style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }} />
      <video ref={webcamVideoRef} muted playsInline style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }} />

      {/* Side by side on wide screens: the preview stays pinned on the left
          while the settings scroll on the right, so every tweak is visible
          as you make it. Stacked on smaller screens. */}
      <div
        className={`grid gap-6 ${
          stage === "stopped" ? "mx-auto w-full max-w-4xl" : "lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start xl:grid-cols-[minmax(0,1fr)_26rem]"
        }`}
      >
        <div className="space-y-4 lg:sticky lg:top-6">
          {/* Before a screen is shared, this is the setup preview: the
              background, your live face cam (camera + mic are requested on
              page load) and a placeholder for the screen. Hover the face
              frame to move/resize it (see FaceFrameEditor). */}
          <CapturePreview
            canvasRef={canvasRef}
            countdown={countdown}
            showCountdown={stage === "countdown"}
            hidden={false}
            playbackUrl={stage === "stopped" ? videoUrl : null}
            faceFrame={showFaceFrame ? faceFrame : undefined}
            onFaceFrameChange={customizing ? setFaceFrame : undefined}
            faceFramePlaceholder={!cameraLive}
          />

          {(customizing || recordingNow) && (
            <RecordingControls
              stage={stage}
              elapsedSeconds={rec.elapsedSeconds}
              deviceStatus={deviceStatus}
              onRequestDevices={() => void rec.requestDevices()}
              camAvailable={camAvailable}
              camOn={camOn}
              onToggleCam={rec.toggleCam}
              micAvailable={rec.micAvailable}
              micOn={rec.micOn}
              micStream={rec.micStream}
              onToggleMic={rec.toggleMic}
              onShareScreen={() => void rec.handleShareScreen()}
              onCancelLive={rec.handleCancelLive}
              onPause={rec.handlePause}
              onResume={rec.handleResume}
              onStop={() => void rec.handleStop()}
              onBeginCountdown={rec.handleBeginCountdown}
            />
          )}

          {stage === "stopped" && recordingBlob && (
            <div className="space-y-4 rounded-[1.75rem] border border-border bg-card p-6">
              <h2 className="font-heading text-lg font-semibold tracking-tight">Recording finished</h2>

              {downloadedFilename && <Alert variant="success">Downloaded as {downloadedFilename}</Alert>}

              <div className="flex flex-col gap-3 sm:flex-row">
                <Button type="button" onClick={handleDownloadAgain} className="w-full sm:w-auto">
                  <Download className="h-4 w-4" />
                  Download again
                </Button>
                <Button type="button" variant="ghost" onClick={handleDiscard} className="w-full sm:w-auto">
                  <RotateCcw className="h-4 w-4" />
                  Discard & record another
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                The video file only downloads to your computer — it&apos;s never uploaded anywhere.
              </p>
            </div>
          )}
        </div>

        {customizing && <CustomizePanel rec={rec} />}

        {(recordingNow || stage === "countdown") && (
          <div className="space-y-2 rounded-[1.75rem] border border-border bg-card p-4">
            <p className="text-sm font-medium">Switch layout</p>
            <p className="text-xs text-muted-foreground">Changes apply to the recording instantly.</p>
            <LayoutPicker
              screenPlacement={rec.screenPlacement}
              faceFrame={faceFrame}
              camOn={camOn}
              onApply={rec.applyLayout}
              compact
            />
          </div>
        )}
      </div>
    </main>
  );
}
