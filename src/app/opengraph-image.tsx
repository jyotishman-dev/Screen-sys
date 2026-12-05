import { ImageResponse } from "next/og";

import { PRODUCT_NAME } from "@/lib/constants";

// Generated Open Graph / Twitter card image — the preview shown when a link
// to this site is pasted into WhatsApp, Slack, X, etc. Drawn in the site's
// own theme (white + pink-600): a fan of tilted "recording" frames on the
// left — each a little composition like the app makes (background, screen
// window, face-cam bubble) — and the pitch on the right.
//
// next/og (Satori) only supports a subset of CSS: flexbox layout, and every
// element with more than one child needs an explicit display: flex.

export const alt = `${PRODUCT_NAME} — record beautiful videos with your face cam, right in your browser`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const PINK = "#db2777";
const INK = "#09090b";

/** Outfit (the site's font) from Google Fonts as TTF — Satori can't read
 * woff2. Falls back to the built-in font if the fetch fails (e.g. offline
 * builds), so the image always renders. */
async function loadOutfit(weight: number): Promise<ArrayBuffer | null> {
  try {
    const css = await fetch(`https://fonts.googleapis.com/css2?family=Outfit:wght@${weight}`).then((r) => r.text());
    const url = css.match(/src: url\((.+?)\) format\('(?:truetype|opentype)'\)/)?.[1];
    if (!url) return null;
    return await fetch(url).then((r) => r.arrayBuffer());
  } catch {
    return null;
  }
}

/** A simple head-and-shoulders silhouette standing in for the face cam. */
function Avatar({ size, skin, shirt, bg }: { size: number; skin: string; shirt: string; bg: string }) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "flex-end",
        width: "100%",
        height: "100%",
        background: bg,
        overflow: "hidden",
      }}
    >
      <div style={{ width: size * 0.36, height: size * 0.36, borderRadius: 999, background: skin, marginBottom: size * 0.04 }} />
      <div
        style={{
          width: size * 0.72,
          height: size * 0.34,
          borderTopLeftRadius: size * 0.36,
          borderTopRightRadius: size * 0.36,
          background: shirt,
        }}
      />
    </div>
  );
}

/** A little browser window with placeholder content — the "shared screen". */
function ScreenWindow({ width, height, accent }: { width: number; height: number; accent: string }) {
  const bar = (w: number, color = "#e4e4e7") => (
    <div style={{ width: w, height: Math.max(6, height * 0.045), borderRadius: 999, background: color }} />
  );
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width,
        height,
        borderRadius: 12,
        background: "#ffffff",
        overflow: "hidden",
        boxShadow: "0 12px 30px rgba(0,0,0,0.25)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 5, height: height * 0.11, padding: "0 10px", background: "#f4f4f5" }}>
        <div style={{ width: 7, height: 7, borderRadius: 999, background: "#f87171" }} />
        <div style={{ width: 7, height: 7, borderRadius: 999, background: "#fbbf24" }} />
        <div style={{ width: 7, height: 7, borderRadius: 999, background: "#34d399" }} />
      </div>
      <div style={{ display: "flex", flex: 1, gap: width * 0.04, padding: width * 0.05 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: height * 0.06, width: width * 0.22 }}>
          {bar(width * 0.2)}
          {bar(width * 0.16)}
          {bar(width * 0.18)}
          {bar(width * 0.14)}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: height * 0.06, flex: 1 }}>
          {bar(width * 0.42, INK)}
          <div style={{ display: "flex", width: "100%", height: height * 0.3, borderRadius: 8, background: accent }} />
          {bar(width * 0.55)}
          {bar(width * 0.4)}
        </div>
      </div>
    </div>
  );
}

/** One tilted video frame: background + screen + face-cam bubble. */
function VideoFrame({
  width,
  height,
  rotate,
  left,
  top,
  background,
  accent,
  face,
  rec,
  bubbleAt = "bottom-left",
}: {
  width: number;
  height: number;
  rotate: number;
  left: number;
  top: number;
  background: string;
  accent: string;
  face: { skin: string; shirt: string; bg: string };
  rec?: string;
  /** Which corner the face-cam bubble sits in. */
  bubbleAt?: "bottom-left" | "top-left" | "bottom-right";
}) {
  const bubble = height * 0.36;
  return (
    <div
      style={{
        position: "absolute",
        left,
        top,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width,
        height,
        borderRadius: 22,
        backgroundImage: background,
        border: "6px solid #ffffff",
        boxShadow: "0 24px 60px rgba(219,39,119,0.28)",
        transform: `rotate(${rotate}deg)`,
      }}
    >
      <ScreenWindow width={width * 0.78} height={height * 0.74} accent={accent} />
      <div
        style={{
          position: "absolute",
          ...(bubbleAt === "bottom-right" ? { right: width * 0.04 } : { left: width * 0.04 }),
          ...(bubbleAt === "top-left" ? { top: height * 0.05 } : { bottom: height * 0.05 }),
          display: "flex",
          width: bubble,
          height: bubble,
          borderRadius: 999,
          border: "4px solid #ffffff",
          overflow: "hidden",
          boxShadow: "0 8px 20px rgba(0,0,0,0.3)",
        }}
      >
        <Avatar size={bubble} {...face} />
      </div>
      {rec && (
        <div
          style={{
            position: "absolute",
            right: width * 0.04,
            top: height * 0.05,
            display: "flex",
            alignItems: "center",
            gap: 7,
            padding: "5px 12px",
            borderRadius: 999,
            background: "rgba(9,9,11,0.75)",
            color: "#ffffff",
            fontSize: 16,
            fontWeight: 600,
          }}
        >
          <div style={{ width: 9, height: 9, borderRadius: 999, background: "#ef4444" }} />
          {rec}
        </div>
      )}
    </div>
  );
}

function Check({ children }: { children: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 25, color: INK }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: 30,
          height: 30,
          borderRadius: 999,
          background: "#fce7f3",
          color: PINK,
          fontSize: 18,
          fontWeight: 700,
        }}
      >
        ✓
      </div>
      {children}
    </div>
  );
}

export default async function Image() {
  const [regular, bold] = await Promise.all([loadOutfit(400), loadOutfit(700)]);
  const fonts = [
    ...(regular ? [{ name: "Outfit", data: regular, weight: 400 as const, style: "normal" as const }] : []),
    ...(bold ? [{ name: "Outfit", data: bold, weight: 700 as const, style: "normal" as const }] : []),
  ];

  return new ImageResponse(
    (
      <div
        style={{
          position: "relative",
          display: "flex",
          width: "100%",
          height: "100%",
          background: "#ffffff",
          backgroundImage:
            "radial-gradient(circle at 18% 30%, #fce7f3 0%, rgba(252,231,243,0) 45%), radial-gradient(circle at 40% 95%, #fdf2f8 0%, rgba(253,242,248,0) 40%)",
          fontFamily: fonts.length ? "Outfit" : "sans-serif",
          overflow: "hidden",
        }}
      >
        {/* Left: a fan of recordings */}
        <VideoFrame
          width={360}
          height={225}
          rotate={-9}
          left={28}
          top={46}
          background="linear-gradient(135deg, #f6416c 0%, #f8b500 100%)"
          accent="#fde68a"
          face={{ skin: "#f1c27d", shirt: "#1e293b", bg: "#fef3c7" }}
          bubbleAt="top-left"
        />
        <VideoFrame
          width={340}
          height={212}
          rotate={8}
          left={290}
          top={360}
          background="linear-gradient(135deg, #0ba360 0%, #3cba92 100%)"
          accent="#a7f3d0"
          face={{ skin: "#8d5524", shirt: PINK, bg: "#d1fae5" }}
          bubbleAt="bottom-right"
        />
        <VideoFrame
          width={440}
          height={275}
          rotate={-2}
          left={110}
          top={200}
          background="linear-gradient(135deg, #db2777 0%, #8b5cf6 100%)"
          accent="#fbcfe8"
          face={{ skin: "#e0ac69", shirt: "#4f46e5", bg: "#ede9fe" }}
          rec="REC 00:42"
        />

        {/* Right: the pitch */}
        <div
          style={{
            position: "absolute",
            right: 40,
            top: 0,
            bottom: 0,
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            width: 530,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: 52,
                height: 52,
                borderRadius: 15,
                background: PINK,
              }}
            >
              <div style={{ width: 18, height: 18, borderRadius: 999, background: "#ffffff" }} />
            </div>
            <div style={{ fontSize: 38, fontWeight: 700, color: INK, letterSpacing: -1 }}>{PRODUCT_NAME}</div>
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              marginTop: 26,
              fontSize: 46,
              fontWeight: 700,
              lineHeight: 1.1,
              letterSpacing: -1.5,
              color: INK,
            }}
          >
            <div style={{ display: "flex" }}>Record beautiful videos,</div>
            <div style={{ display: "flex", color: PINK }}>right in your browser.</div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 30 }}>
            <Check>Face cam you can drag &amp; resize</Check>
            <Check>One-click layouts &amp; backgrounds</Check>
            <Check>Free · no sign-up · nothing uploaded</Check>
          </div>

          <div
            style={{
              display: "flex",
              alignSelf: "flex-start",
              marginTop: 34,
              padding: "12px 26px",
              borderRadius: 999,
              background: PINK,
              color: "#ffffff",
              fontSize: 22,
              fontWeight: 700,
              boxShadow: "0 10px 24px rgba(219,39,119,0.35)",
            }}
          >
            screensy.amitesh.work
          </div>
        </div>
      </div>
    ),
    { ...size, fonts: fonts.length ? fonts : undefined }
  );
}
