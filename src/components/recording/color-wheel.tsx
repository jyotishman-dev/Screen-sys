"use client";

import { useRef, useState, type PointerEvent } from "react";

// An HSV colour wheel: hue goes round the circle (red at the top, then
// clockwise through yellow, green, cyan, blue, magenta), saturation goes
// from white in the middle to full colour at the rim, and a brightness
// slider underneath darkens the whole thing. Plus a hex field for typing
// an exact colour.
//
// It keeps its own HSV state rather than deriving everything from the
// `value` hex: hex → HSV loses the hue for greys/black (and saturation for
// black), so round-tripping every change through hex would make the
// marker jump to red whenever you drag brightness to zero.

export function ColorWheel({
  value,
  onChange,
  size = 168,
}: {
  value: string;
  onChange: (hex: string) => void;
  size?: number;
}) {
  const wheelRef = useRef<HTMLDivElement>(null);
  const [hsv, setHsv] = useState(() => hexToHsv(value));
  const [lastValue, setLastValue] = useState(value);
  const [hexText, setHexText] = useState(value);

  // Resync when the value changes from outside (e.g. switching which
  // gradient stop is being edited) — React's "adjust state on prop
  // change" pattern, done during render rather than in an effect.
  if (value.toLowerCase() !== lastValue.toLowerCase()) {
    setLastValue(value);
    setHexText(value);
    if (hsvToHex(hsv).toLowerCase() !== value.toLowerCase()) setHsv(hexToHsv(value));
  }

  function commit(next: Hsv) {
    setHsv(next);
    const hex = hsvToHex(next);
    setLastValue(hex);
    setHexText(hex);
    onChange(hex);
  }

  function pickAt(clientX: number, clientY: number) {
    const box = wheelRef.current?.getBoundingClientRect();
    if (!box) return;
    const r = box.width / 2;
    const dx = clientX - (box.left + r);
    const dy = clientY - (box.top + r);
    const hue = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
    const sat = Math.min(1, Math.hypot(dx, dy) / r);
    // Picking from the wheel at zero brightness would show no change at
    // all, so bring it back up to something visible.
    commit({ h: hue, s: sat, v: hsv.v < 0.15 ? 1 : hsv.v });
  }

  function handlePointerDown(e: PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    pickAt(e.clientX, e.clientY);
  }

  function handlePointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    pickAt(e.clientX, e.clientY);
  }

  const markerAngle = (hsv.h * Math.PI) / 180;
  const markerX = 50 + Math.sin(markerAngle) * hsv.s * 50;
  const markerY = 50 - Math.cos(markerAngle) * hsv.s * 50;
  const currentHex = hsvToHex(hsv);

  return (
    <div className="flex flex-col items-center gap-3" style={{ width: size }}>
      <div
        ref={wheelRef}
        role="slider"
        aria-label="Colour wheel: hue and saturation"
        aria-valuetext={currentHex}
        aria-valuenow={Math.round(hsv.h)}
        aria-valuemin={0}
        aria-valuemax={360}
        tabIndex={0}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 15 : 5;
          if (e.key === "ArrowLeft") commit({ ...hsv, h: (hsv.h - step + 360) % 360 });
          else if (e.key === "ArrowRight") commit({ ...hsv, h: (hsv.h + step) % 360 });
          else if (e.key === "ArrowUp") commit({ ...hsv, s: Math.min(1, hsv.s + step / 100) });
          else if (e.key === "ArrowDown") commit({ ...hsv, s: Math.max(0, hsv.s - step / 100) });
          else return;
          e.preventDefault();
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        className="relative cursor-crosshair touch-none rounded-full shadow-inner outline-none ring-offset-2 ring-offset-background focus-visible:ring-2 focus-visible:ring-primary"
        style={{
          width: size,
          height: size,
          background:
            "radial-gradient(circle closest-side, #fff, rgba(255,255,255,0)), conic-gradient(red, yellow, lime, cyan, blue, magenta, red)",
        }}
      >
        {/* Brightness: darkens the whole wheel to match the slider. */}
        <div className="pointer-events-none absolute inset-0 rounded-full bg-black" style={{ opacity: 1 - hsv.v }} />
        <span
          className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.5)]"
          style={{ left: `${markerX}%`, top: `${markerY}%`, background: currentHex }}
        />
      </div>

      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={hsv.v}
        onChange={(e) => commit({ ...hsv, v: Number(e.target.value) })}
        aria-label="Brightness"
        className="h-2 w-full cursor-pointer appearance-none rounded-full"
        style={{ background: `linear-gradient(to right, #000, ${hsvToHex({ ...hsv, v: 1 })})` }}
      />

      <label className="flex w-full items-center gap-2 text-xs text-muted-foreground">
        <span className="h-6 w-6 shrink-0 rounded-md border border-border" style={{ background: currentHex }} />
        <input
          type="text"
          value={hexText}
          onChange={(e) => {
            const raw = e.target.value.trim();
            setHexText(raw);
            const hex = normalizeHex(raw);
            if (hex) {
              setHsv(hexToHsv(hex));
              setLastValue(hex);
              onChange(hex);
            }
          }}
          onBlur={() => setHexText(currentHex)}
          spellCheck={false}
          maxLength={7}
          aria-label="Hex colour"
          className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs uppercase text-foreground"
        />
      </label>
    </div>
  );
}

// ── Colour maths ─────────────────────────────────────────────────────

interface Hsv {
  /** 0–360 */
  h: number;
  /** 0–1 */
  s: number;
  /** 0–1 */
  v: number;
}

/** Accepts "#abc", "abc", "#aabbcc" or "aabbcc"; returns "#aabbcc" or null. */
export function normalizeHex(raw: string): string | null {
  const m = raw.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(m)) {
    return `#${m
      .split("")
      .map((c) => c + c)
      .join("")}`.toLowerCase();
  }
  if (/^[0-9a-f]{6}$/i.test(m)) return `#${m}`.toLowerCase();
  return null;
}

function hexToHsv(hex: string): Hsv {
  const n = normalizeHex(hex) ?? "#000000";
  const r = parseInt(n.slice(1, 3), 16) / 255;
  const g = parseInt(n.slice(3, 5), 16) / 255;
  const b = parseInt(n.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

function hsvToHex({ h, s, v }: Hsv): string {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  const toHex = (n: number) =>
    Math.round((n + m) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}
