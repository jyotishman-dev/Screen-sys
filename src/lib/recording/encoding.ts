// The OBS-style recorder: encodes the composited canvas with WebCodecs
// (hardware H.264 when the machine has it) and muxes a real MP4 with
// mediabunny. Runs inside the compositor worker (compositor.worker.ts), so
// nothing here touches the page or its main thread.
//
// Compared with MediaRecorder on canvas.captureStream():
// - each encoded frame is exactly the frame that was just drawn, stamped
//   with the time it was drawn — no separate capture clock sampling the
//   canvas at its own moments;
// - the encoder runs at a fixed, explicit config (bitrate, keyframes every
//   2s, hardware preferred) instead of whatever the browser picks;
// - if the encoder ever falls behind, a frame is skipped and the rest of
//   the timeline stays real-time, instead of a growing backlog.
//
// Output is written through a StreamTarget into IndexedDB (chunk-store.ts)
// as it's produced, so a long recording doesn't sit in memory; the final
// file is stitched back together from those positioned writes on stop.

import {
  AudioSample,
  AudioSampleSource,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  WebMOutputFormat,
  type StreamTargetChunk,
} from "mediabunny";

import { createChunkStore } from "@/lib/recording/chunk-store";
import { AUDIO_BITS_PER_SECOND, VIDEO_BITS_PER_SECOND } from "@/lib/recording/quality";

type Container = "mp4" | "webm";

interface VideoChoice {
  codec: "avc" | "vp9" | "vp8";
  fullCodecString: string;
  hardwareAcceleration: HardwareAcceleration;
  container: Container;
}

// In order of preference. H.264 first: it's what every machine has a
// hardware encoder for, and what every player and editor opens. Hardware
// first, then the same codec in software, then VP9/VP8 (always available
// in Chromium) in WebM as the last resort.
const VIDEO_CANDIDATES: VideoChoice[] = [
  { codec: "avc", fullCodecString: "avc1.640028", hardwareAcceleration: "prefer-hardware", container: "mp4" }, // High@4.0
  { codec: "avc", fullCodecString: "avc1.4d0028", hardwareAcceleration: "prefer-hardware", container: "mp4" }, // Main@4.0
  { codec: "avc", fullCodecString: "avc1.640028", hardwareAcceleration: "no-preference", container: "mp4" },
  { codec: "avc", fullCodecString: "avc1.42e028", hardwareAcceleration: "no-preference", container: "mp4" }, // Constrained Baseline
  { codec: "vp9", fullCodecString: "vp09.00.40.08", hardwareAcceleration: "no-preference", container: "webm" },
  { codec: "vp8", fullCodecString: "vp8", hardwareAcceleration: "no-preference", container: "webm" },
];

let videoChoicePromise: Promise<VideoChoice | null> | null = null;

/** The first video config this machine can actually encode (memoised —
 * the answer doesn't change within a session). */
export function pickVideoCodec(width: number, height: number, fps: number): Promise<VideoChoice | null> {
  videoChoicePromise ??= (async () => {
    for (const candidate of VIDEO_CANDIDATES) {
      try {
        const { supported } = await VideoEncoder.isConfigSupported({
          codec: candidate.fullCodecString,
          width,
          height,
          bitrate: VIDEO_BITS_PER_SECOND,
          framerate: fps,
          hardwareAcceleration: candidate.hardwareAcceleration,
          latencyMode: "realtime",
        });
        if (supported) return candidate;
      } catch {
        // An invalid/unknown config throws instead of returning false.
      }
    }
    return null;
  })();
  return videoChoicePromise;
}

async function pickAudioCodec(
  container: Container,
  sampleRate: number,
  numberOfChannels: number
): Promise<"aac" | "opus" | null> {
  const candidates: { codec: "aac" | "opus"; full: string }[] =
    container === "mp4"
      ? [
          { codec: "aac", full: "mp4a.40.2" },
          { codec: "opus", full: "opus" },
        ]
      : [{ codec: "opus", full: "opus" }];
  for (const { codec, full } of candidates) {
    try {
      const { supported } = await AudioEncoder.isConfigSupported({
        codec: full,
        sampleRate,
        numberOfChannels,
        bitrate: AUDIO_BITS_PER_SECOND,
      });
      if (supported) return codec;
    } catch {
      // Unsupported.
    }
  }
  return null;
}

/** A write from the muxer: `data` belongs at byte `position` of the file. */
interface PositionedWrite {
  position: number;
  data: Blob;
}

/** Collects the muxer's writes in memory and saves them to IndexedDB in
 * batches, about once a second. The muxer awaits every write (and flushes
 * after each chunk of samples), so writing straight to IndexedDB put a
 * database transaction — tens of milliseconds on a slow disk — in the path
 * of every frame and every 10ms of audio. That stalled the encoder until
 * nearly every frame was skipped. Contiguous writes are merged, so a
 * batch is usually a single record. */
class BatchedWriter {
  private pending: { position: number; parts: Blob[]; size: number }[] = [];
  private timer: ReturnType<typeof setInterval>;
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private store: ReturnType<typeof createChunkStore<PositionedWrite>>,
    intervalMs = 1000
  ) {
    this.timer = setInterval(() => this.save(), intervalMs);
  }

  write(position: number, bytes: Uint8Array) {
    const data = new Blob([bytes as Uint8Array<ArrayBuffer>]); // copies — the muxer may reuse its buffer
    const last = this.pending[this.pending.length - 1];
    if (last && last.position + last.size === position) {
      last.parts.push(data);
      last.size += data.size;
    } else {
      this.pending.push({ position, parts: [data], size: data.size });
    }
  }

  private save(): Promise<void> {
    const batch = this.pending;
    this.pending = [];
    for (const { position, parts } of batch) {
      this.saving = this.store.add({ position, data: new Blob(parts) });
    }
    return this.saving;
  }

  /** Saves everything still pending and stops the timer. */
  async close() {
    clearInterval(this.timer);
    await this.save();
  }

  dispose() {
    clearInterval(this.timer);
    this.pending = [];
  }
}

/** Replays the muxer's positioned writes into one Blob. Writes are almost
 * all appends; the few that go back (the MP4 header's size fields, patched
 * at the end) splice into what's there, which Blob.slice does without
 * copying any bytes. */
function assemble(writes: PositionedWrite[], type: string): Blob {
  let parts: BlobPart[] = [];
  let size = 0;
  for (const { position, data } of writes) {
    if (position === size) {
      parts.push(data);
      size += data.size;
    } else if (position > size) {
      parts.push(new Uint8Array(position - size), data);
      size = position + data.size;
    } else {
      const whole = new Blob(parts);
      parts = [whole.slice(0, position), data, whole.slice(position + data.size)];
      size = Math.max(size, position + data.size);
    }
  }
  return new Blob(parts, { type });
}

export interface WebCodecsRecorderOptions {
  canvas: OffscreenCanvas;
  fps: number;
  /** Mic format, or null to record without an audio track. */
  audio: { sampleRate: number; numberOfChannels: number } | null;
  /** Clock shared with the frame loop (performance.now() in the worker). */
  now: number;
}

export class WebCodecsRecorder {
  readonly fileExtension: Container;
  readonly mimeType: string;
  /** Frames skipped because the encoder hadn't finished the previous one. */
  droppedFrames = 0;

  private paused = false;
  private startedAt: number;
  private pausedTotal = 0;
  private pausedAt: number | null = null;
  private lastVideoTs = -1;
  private videoBusy: Promise<void> | null = null;
  // Audio follows the mic's own clock, re-anchored to the video timeline
  // at the start and after every resume (see addAudio).
  private audioClockOffset: number | null = null;
  private lastAudioEnd = 0;
  private audioQueue: Promise<void> = Promise.resolve();
  private failure: unknown = null;

  private constructor(
    private output: Output,
    private videoSource: CanvasSource,
    private audioSource: AudioSampleSource | null,
    private store: ReturnType<typeof createChunkStore<PositionedWrite>>,
    private writer: BatchedWriter,
    private fps: number,
    container: Container,
    now: number
  ) {
    this.fileExtension = container;
    this.mimeType = container === "mp4" ? "video/mp4" : "video/webm";
    this.startedAt = now;
  }

  /** Null when this machine can't encode any supported codec (the caller
   * then has nothing to record with in the worker). */
  static async create(options: WebCodecsRecorderOptions): Promise<WebCodecsRecorder | null> {
    const { canvas, fps, audio } = options;
    const video = await pickVideoCodec(canvas.width, canvas.height, fps);
    if (!video) return null;
    const audioCodec = audio ? await pickAudioCodec(video.container, audio.sampleRate, audio.numberOfChannels) : null;

    const store = createChunkStore<PositionedWrite>();
    const writer = new BatchedWriter(store);
    const writable = new WritableStream<StreamTargetChunk>({
      // Returns immediately — see BatchedWriter for why the muxer mustn't
      // wait on the database.
      write: (chunk) => writer.write(chunk.position, chunk.data),
    });
    const output = new Output({
      format: video.container === "mp4" ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat(),
      target: new StreamTarget(writable, { chunked: true, chunkSize: 4 * 1024 * 1024 }),
    });

    const videoSource = new CanvasSource(canvas, {
      codec: video.codec,
      fullCodecString: video.fullCodecString,
      hardwareAcceleration: video.hardwareAcceleration,
      bitrate: VIDEO_BITS_PER_SECOND,
      bitrateMode: "variable",
      // "realtime", not "quality": in quality mode hardware H.264 encoders
      // hold several frames back before emitting any, and mediabunny stops
      // feeding the encoder once 4 frames are queued — so each frame
      // waited seconds and nearly all were skipped. Realtime emits every
      // frame as soon as it's encoded (what OBS's recording encoders do
      // too); at 8 Mbps the quality difference is negligible.
      latencyMode: "realtime",
      keyFrameInterval: 2,
      contentHint: "detail",
    });
    output.addVideoTrack(videoSource);

    let audioSource: AudioSampleSource | null = null;
    if (audioCodec) {
      audioSource = new AudioSampleSource({ codec: audioCodec, bitrate: AUDIO_BITS_PER_SECOND });
      output.addAudioTrack(audioSource);
    }

    await output.start();
    // Re-read the clock: picking codecs and starting the output take a
    // moment, and the timeline should start now, not before that.
    return new WebCodecsRecorder(
      output,
      videoSource,
      audioSource,
      store,
      writer,
      fps,
      video.container,
      performance.now()
    );
  }

  private videoTime(now: number): number {
    return (now - this.startedAt - this.pausedTotal) / 1000;
  }

  /** Encodes what's on the canvas right now. Call straight after drawing. */
  captureFrame(now: number) {
    if (this.paused || this.failure) return;
    if (this.videoBusy) {
      this.droppedFrames++;
      return;
    }
    const ts = this.videoTime(now);
    if (ts <= this.lastVideoTs) return;
    this.lastVideoTs = ts;
    this.videoBusy = this.videoSource
      .add(ts, 1 / this.fps)
      .catch((err) => {
        this.failure = err;
      })
      .finally(() => {
        this.videoBusy = null;
      });
  }

  /** Takes ownership of `data` (always closes it). */
  addAudio(data: AudioData, now: number) {
    if (!this.audioSource || this.paused || this.failure) {
      data.close();
      return;
    }
    const dataTime = data.timestamp / 1e6;
    // Anchor the mic's clock to the video timeline on the first chunk
    // (and the first one after each resume); in between, follow the mic's
    // own timestamps so dropped/late chunks keep their real spacing.
    this.audioClockOffset ??= dataTime - this.videoTime(now);
    const ts = Math.max(this.lastAudioEnd, dataTime - this.audioClockOffset);
    const sample = new AudioSample(data);
    sample.setTimestamp(ts);
    this.lastAudioEnd = ts + sample.duration;
    const source = this.audioSource;
    this.audioQueue = this.audioQueue
      .then(() => source.add(sample))
      .catch((err) => {
        this.failure = err;
      })
      .finally(() => {
        sample.close();
        data.close();
      });
  }

  pause(now: number) {
    if (this.paused) return;
    this.paused = true;
    this.pausedAt = now;
  }

  resume(now: number) {
    if (!this.paused) return;
    if (this.pausedAt !== null) this.pausedTotal += now - this.pausedAt;
    this.pausedAt = null;
    this.audioClockOffset = null;
    this.paused = false;
  }

  /** Finishes the file and returns it. */
  async stop(): Promise<Blob> {
    this.paused = true;
    await this.videoBusy;
    await this.audioQueue;
    if (this.failure) {
      await this.output.cancel().catch(() => {});
      this.writer.dispose();
      await this.store.clear();
      throw this.failure instanceof Error ? this.failure : new Error(String(this.failure));
    }
    this.videoSource.close();
    this.audioSource?.close();
    await this.output.finalize();
    await this.writer.close();
    const writes = await this.store.readAllInOrder();
    const blob = assemble(writes, this.mimeType);
    await this.store.clear();
    return blob;
  }

  /** Abandons the recording (worker shutting down, page unloading). */
  async cancel() {
    this.paused = true;
    await this.output.cancel().catch(() => {});
    this.writer.dispose();
    await this.store.clear().catch(() => {});
  }
}
