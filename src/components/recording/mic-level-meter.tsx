"use client";

import { useEffect, useRef } from "react";

// A tiny live input-level meter, so you can see your mic is actually
// picking you up before you hit record. Reads the stream through a Web
// Audio AnalyserNode and writes straight to the bars' style on every
// animation frame — deliberately no React state, which would re-render
// the whole page ~60 times a second. And only ~15 updates a second rather
// than every display refresh: plenty for a level meter, and it leaves the
// main thread free (on browsers where the recording is drawn there).

const BARS = 5;
const UPDATE_INTERVAL_MS = 1000 / 15;

export function MicLevelMeter({ stream, active }: { stream: MediaStream | null; active: boolean }) {
  const barsRef = useRef<(HTMLSpanElement | null)[]>([]);

  useEffect(() => {
    const bars = barsRef.current;
    const reset = () => bars.forEach((bar) => bar && (bar.style.transform = "scaleY(0.15)"));
    if (!stream || !active || stream.getAudioTracks().length === 0) {
      reset();
      return;
    }

    const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const audioCtx = new AudioCtx();
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    let frame = 0;
    let smoothed = 0;
    let lastUpdate = 0;

    const tick = (time: number) => {
      frame = requestAnimationFrame(tick);
      if (time - lastUpdate < UPDATE_INTERVAL_MS) return;
      lastUpdate = time;
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const v of data) {
        const centred = (v - 128) / 128;
        sum += centred * centred;
      }
      const rms = Math.sqrt(sum / data.length);
      // Speech RMS is small; boost and ease so the meter reads naturally.
      smoothed = Math.max(Math.min(1, rms * 4.5), smoothed * 0.7);
      bars.forEach((bar, i) => {
        if (!bar) return;
        const threshold = i / BARS;
        const level = Math.min(1, Math.max(0.15, (smoothed - threshold) * BARS + 0.15));
        bar.style.transform = `scaleY(${level})`;
      });
    };
    frame = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frame);
      source.disconnect();
      void audioCtx.close();
      reset();
    };
  }, [stream, active]);

  return (
    <span className="flex h-4 items-end gap-0.5" aria-hidden>
      {Array.from({ length: BARS }, (_, i) => (
        <span
          key={i}
          ref={(el) => {
            barsRef.current[i] = el;
          }}
          className={`block w-1 origin-bottom rounded-full transition-transform duration-100 ${active ? "bg-emerald-500" : "bg-muted-foreground/40"}`}
          style={{ height: `${50 + i * 12.5}%`, transform: "scaleY(0.15)" }}
        />
      ))}
    </span>
  );
}
