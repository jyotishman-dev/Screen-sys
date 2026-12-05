import { Circle, Mic, MicOff, MonitorUp, Pause, Play, RefreshCw, Square, Video, VideoOff } from "lucide-react";

import { MicLevelMeter } from "@/components/recording/mic-level-meter";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import type { DeviceStatus, Stage } from "@/lib/recording/use-screen-recording";

// The bar under the preview, across every stage before "stopped":
// - setup: camera/mic toggles (live from page load) + mic level, and
//   "Share your screen"
// - live: same toggles, "Start recording", and "Share a different screen"
// - recording/paused: timer, toggles, pause/resume/stop
export function RecordingControls({
  stage,
  elapsedSeconds,
  maxSeconds,
  deviceStatus,
  onRequestDevices,
  camAvailable,
  camOn,
  onToggleCam,
  micAvailable,
  micOn,
  micStream,
  onToggleMic,
  onShareScreen,
  onCancelLive,
  onPause,
  onResume,
  onStop,
  onBeginCountdown,
}: {
  stage: Stage;
  elapsedSeconds: number;
  /** Shown as "/ Ns" next to the timer — omit for no cap. */
  maxSeconds?: number;
  deviceStatus: DeviceStatus;
  onRequestDevices: () => void;
  camAvailable: boolean;
  camOn: boolean;
  onToggleCam: () => void;
  micAvailable: boolean;
  micOn: boolean;
  micStream: MediaStream | null;
  onToggleMic: () => void;
  onShareScreen: () => void;
  onCancelLive?: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onBeginCountdown: () => void;
}) {
  const minutes = String(Math.floor(elapsedSeconds / 60)).padStart(2, "0");
  const seconds = String(elapsedSeconds % 60).padStart(2, "0");
  const recordingNow = stage === "recording" || stage === "paused";

  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          {recordingNow && (
            <span className="mr-2 flex items-center gap-2 font-mono text-lg">
              {stage === "recording" && <span className="h-2 w-2 animate-pulse rounded-full bg-destructive" />}
              {minutes}:{seconds}
              {maxSeconds !== undefined && (
                <span className="text-sm font-normal text-muted-foreground">/ {maxSeconds}s</span>
              )}
            </span>
          )}
          {camAvailable && (
            <IconButton label={camOn ? "Turn camera off" : "Turn camera on"} onClick={onToggleCam}>
              {camOn ? <Video className="h-5 w-5" /> : <VideoOff className="h-5 w-5" />}
            </IconButton>
          )}
          {micAvailable && (
            <span className="flex items-center gap-1.5">
              <IconButton label={micOn ? "Mute mic" : "Unmute mic"} onClick={onToggleMic}>
                {micOn ? <Mic className="h-5 w-5" /> : <MicOff className="h-5 w-5" />}
              </IconButton>
              <MicLevelMeter stream={micStream} active={micOn} />
            </span>
          )}
          {stage === "recording" && (
            <IconButton label="Pause recording" onClick={onPause}>
              <Pause className="h-5 w-5" />
            </IconButton>
          )}
          {stage === "paused" && (
            <IconButton label="Resume recording" onClick={onResume}>
              <Play className="h-5 w-5" />
            </IconButton>
          )}
          {recordingNow && (
            <IconButton label="Stop recording" variant="destructive" onClick={onStop}>
              <Square className="h-5 w-5" />
            </IconButton>
          )}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          {stage === "live" && onCancelLive && (
            <Button type="button" variant="ghost" size="sm" onClick={onCancelLive}>
              <MonitorUp className="h-4 w-4" />
              Share a different screen
            </Button>
          )}
          {stage === "setup" && (
            <Button type="button" onClick={onShareScreen} className="w-full sm:w-auto">
              <MonitorUp className="h-4 w-4" />
              Share your screen
            </Button>
          )}
          {stage === "live" && (
            <Button type="button" onClick={onBeginCountdown} className="w-full sm:w-auto">
              <Circle className="h-4 w-4 fill-current" />
              Start recording
            </Button>
          )}
        </div>
      </div>

      {(stage === "setup" || stage === "live") && deviceStatus === "requesting" && (
        <p className="text-xs text-muted-foreground">
          Allow camera and microphone access in your browser to see yourself in the preview.
        </p>
      )}
      {(stage === "setup" || stage === "live") && deviceStatus === "blocked" && (
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          Camera and microphone are blocked — allow them from the icon in your address bar, then
          <button
            type="button"
            onClick={onRequestDevices}
            className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-2 hover:underline"
          >
            <RefreshCw className="h-3 w-3" />
            try again
          </button>
        </p>
      )}
      {(stage === "setup" || stage === "live") && deviceStatus === "ready" && (!camAvailable || !micAvailable) && (
        <p className="text-xs text-muted-foreground">
          {!camAvailable ? "No camera found — you can still record your screen." : "No microphone found — the recording will be silent."}
        </p>
      )}
      {stage === "setup" && (
        <p className="text-xs text-muted-foreground">
          Tip: share a different window, or your whole screen — not this browser tab — to avoid an infinite mirror
          effect.
        </p>
      )}
    </div>
  );
}
