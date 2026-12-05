"use client";

import { Ban, Check, ImagePlus, Monitor, Palette, Plus, Save, X } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent } from "react";

import { ColorWheel } from "@/components/recording/color-wheel";
import {
  BACKGROUND_PRESETS,
  backgroundCss,
  backgroundKey,
  backgroundSupportsBlur,
  BLURRED_SCREEN_BACKGROUND,
  DEFAULT_BACKGROUND,
  loadCustomBackgrounds,
  MAX_CUSTOM_BACKGROUNDS,
  NO_BACKGROUND,
  saveCustomBackgrounds,
  type Background,
} from "@/lib/recording/background";
import { addImage, deleteImage, listImages } from "@/lib/recording/image-store";
import { MAX_SCREEN_SCALE, MIN_SCREEN_SCALE, type ScreenPlacement } from "@/lib/recording/layouts";

// Everything about what's behind the screen share: a curated preset, no
// background at all (screen fills the frame), a custom solid colour /
// gradient built with the colour wheel (savable to "your backgrounds" in
// localStorage), an uploaded image (kept in IndexedDB on this device,
// never uploaded anywhere), or a blurred copy of the shared screen — plus
// a blur amount for images/screen and how big the screen share sits on
// top. Every change shows on the preview instantly.

type Mode = "solid" | "gradient";

const MAX_STOPS = 4;

export function BackgroundPicker({
  background,
  onBackgroundChange,
  blur,
  onBlurChange,
  screenPlacement,
  onScreenPlacementChange,
}: {
  background: Background;
  onBackgroundChange: (bg: Background) => void;
  blur: number;
  onBlurChange: (blur: number) => void;
  screenPlacement: ScreenPlacement;
  onScreenPlacementChange: (placement: ScreenPlacement) => void;
}) {
  const [customs, setCustoms] = useState<Background[]>([]);
  const [images, setImages] = useState<{ id: string; url: string }[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("gradient");
  const [solidColor, setSolidColor] = useState("#6366f1");
  const [stops, setStops] = useState<string[]>(["#6366f1", "#ec4899"]);
  const [angle, setAngle] = useState(135);
  const [editingStop, setEditingStop] = useState(0);

  // localStorage only exists on the client — load after mount so server
  // and client markup agree.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCustoms(loadCustomBackgrounds());
    void listImages().then(setImages);
  }, []);

  async function handleUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-picking the same file
    if (!file) return;
    setUploadError(null);
    setUploading(true);
    try {
      const { id } = await addImage(file);
      setImages(await listImages());
      setEditorOpen(false);
      onBackgroundChange({ type: "image", imageId: id });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Couldn't add that image.");
    } finally {
      setUploading(false);
    }
  }

  async function removeImage(id: string) {
    await deleteImage(id);
    setImages((list) => list.filter((img) => img.id !== id));
    if (background.type === "image" && background.imageId === id) onBackgroundChange(DEFAULT_BACKGROUND);
  }

  const selectedKey = backgroundKey(background);
  const draft: Background =
    mode === "solid" ? { type: "solid", color: solidColor } : { type: "gradient", colors: stops, angle };
  const draftSaved = customs.some((bg) => backgroundKey(bg) === backgroundKey(draft));

  function openEditor() {
    // Start from whatever's selected, so "tweak this preset" just works.
    // Coming from "none", fall back to the last draft so there's something
    // to see behind the screen straight away.
    if (background.type === "solid") {
      setMode("solid");
      setSolidColor(background.color);
    } else if (background.type === "gradient") {
      setMode("gradient");
      setStops(background.colors);
      setAngle(background.angle);
      setEditingStop(0);
      setSolidColor(background.colors[0]);
    } else {
      onBackgroundChange(draft);
    }
    setEditorOpen(true);
  }

  function applyDraft(next: { mode?: Mode; solidColor?: string; stops?: string[]; angle?: number }) {
    const m = next.mode ?? mode;
    const bg: Background =
      m === "solid"
        ? { type: "solid", color: next.solidColor ?? solidColor }
        : { type: "gradient", colors: next.stops ?? stops, angle: next.angle ?? angle };
    onBackgroundChange(bg);
  }

  function updateStop(index: number, color: string) {
    const next = stops.map((c, i) => (i === index ? color : c));
    setStops(next);
    applyDraft({ stops: next });
  }

  function addStop() {
    if (stops.length >= MAX_STOPS) return;
    const next = [...stops, stops[stops.length - 1]];
    setStops(next);
    setEditingStop(next.length - 1);
    applyDraft({ stops: next });
  }

  function removeStop(index: number) {
    if (stops.length <= 2) return;
    const next = stops.filter((_, i) => i !== index);
    setStops(next);
    setEditingStop(Math.min(editingStop, next.length - 1));
    applyDraft({ stops: next });
  }

  function saveDraft() {
    if (draftSaved) return;
    const next = [draft, ...customs].slice(0, MAX_CUSTOM_BACKGROUNDS);
    setCustoms(next);
    saveCustomBackgrounds(next);
  }

  function removeCustom(bg: Background) {
    const next = customs.filter((c) => backgroundKey(c) !== backgroundKey(bg));
    setCustoms(next);
    saveCustomBackgrounds(next);
  }

  const isNone = background.type === "none";
  const sizeDisabled = isNone || !screenPlacement.visible;

  return (
    <div className="space-y-4 rounded-[1.75rem] border border-border bg-card p-4">
      <div className="space-y-2">
        <p className="text-sm font-medium">Background</p>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(3.75rem,1fr))] gap-2">
          <Swatch
            label="No background"
            selected={isNone}
            onClick={() => {
              setEditorOpen(false);
              onBackgroundChange(NO_BACKGROUND);
            }}
            className="bg-[repeating-conic-gradient(var(--color-border)_0%_25%,transparent_0%_50%)] bg-[length:12px_12px]"
          >
            <Ban className="h-4 w-4 text-muted-foreground" />
          </Swatch>

          {BACKGROUND_PRESETS.map((p) => (
            <Swatch
              key={p.id}
              label={p.name}
              selected={selectedKey === backgroundKey(p.background)}
              onClick={() => {
                setEditorOpen(false);
                onBackgroundChange(p.background);
              }}
              style={{ background: backgroundCss(p.background) }}
            />
          ))}

          {customs.map((bg) => (
            <Swatch
              key={backgroundKey(bg)}
              label="Your background"
              selected={selectedKey === backgroundKey(bg)}
              onClick={() => {
                setEditorOpen(false);
                onBackgroundChange(bg);
              }}
              onRemove={() => removeCustom(bg)}
              style={{ background: backgroundCss(bg) }}
            />
          ))}

          {images.map((img) => (
            <Swatch
              key={img.id}
              label="Your image"
              selected={background.type === "image" && background.imageId === img.id}
              onClick={() => {
                setEditorOpen(false);
                onBackgroundChange({ type: "image", imageId: img.id });
              }}
              onRemove={() => void removeImage(img.id)}
              style={{ background: `center / cover no-repeat url(${img.url})` }}
            />
          ))}

          <Swatch
            label="Blurred screen"
            selected={background.type === "screen"}
            onClick={() => {
              setEditorOpen(false);
              onBackgroundChange(BLURRED_SCREEN_BACKGROUND);
              if (blur < 0.2) onBlurChange(0.5);
            }}
            style={{ background: "linear-gradient(135deg, #64748b, #1e293b)" }}
          >
            <Monitor className="h-4 w-4 text-white/90 blur-[0.5px]" />
          </Swatch>

          <Swatch
            label={uploading ? "Adding image…" : "Upload an image"}
            selected={false}
            onClick={() => fileInputRef.current?.click()}
            className="border-dashed border-border bg-background"
          >
            <ImagePlus className={`h-4 w-4 text-muted-foreground ${uploading ? "animate-pulse" : ""}`} />
          </Swatch>

          <Swatch
            label="Custom colour"
            selected={editorOpen}
            onClick={() => (editorOpen ? setEditorOpen(false) : openEditor())}
            style={{ background: "conic-gradient(red, yellow, lime, cyan, blue, magenta, red)" }}
          >
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-background/90 shadow">
              <Palette className="h-3.5 w-3.5" />
            </span>
          </Swatch>
        </div>
        <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={(e) => void handleUpload(e)} />
        {uploadError && <p className="text-xs text-destructive">{uploadError}</p>}
        {background.type === "screen" && (
          <p className="text-xs text-muted-foreground">
            Uses a blurred, zoomed copy of your shared screen — shows once you share it.
          </p>
        )}
      </div>

      {editorOpen && (
        <div className="flex flex-col gap-4 rounded-2xl border border-border bg-background/50 p-4 sm:flex-row sm:items-start">
          <ColorWheel
            value={mode === "solid" ? solidColor : stops[editingStop]}
            onChange={(hex) => {
              if (mode === "solid") {
                setSolidColor(hex);
                applyDraft({ solidColor: hex });
              } else {
                updateStop(editingStop, hex);
              }
            }}
          />

          <div className="flex-1 space-y-4">
            <div className="inline-flex rounded-full border border-border p-0.5 text-xs">
              {(["solid", "gradient"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setMode(m);
                    applyDraft({ mode: m });
                  }}
                  className={`rounded-full px-3 py-1 capitalize transition-colors ${
                    mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>

            {mode === "gradient" && (
              <>
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">Colours — tap one to edit it with the wheel</p>
                  <div className="flex flex-wrap items-center gap-2">
                    {stops.map((color, i) => (
                      <div key={i} className="relative">
                        <button
                          type="button"
                          onClick={() => setEditingStop(i)}
                          aria-label={`Edit colour ${i + 1}`}
                          aria-pressed={editingStop === i}
                          className={`h-8 w-8 rounded-full border border-black/10 ring-2 ring-offset-2 ring-offset-background ${
                            editingStop === i ? "ring-primary" : "ring-transparent"
                          }`}
                          style={{ background: color }}
                        />
                        {stops.length > 2 && (
                          <button
                            type="button"
                            onClick={() => removeStop(i)}
                            aria-label={`Remove colour ${i + 1}`}
                            className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-foreground text-background"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </div>
                    ))}
                    {stops.length < MAX_STOPS && (
                      <button
                        type="button"
                        onClick={addStop}
                        aria-label="Add a colour"
                        className="flex h-8 w-8 items-center justify-center rounded-full border border-dashed border-border text-muted-foreground hover:text-foreground"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>

                <label className="flex items-center gap-3 text-sm">
                  <span className="w-12 shrink-0 text-xs text-muted-foreground">Angle</span>
                  <input
                    type="range"
                    min={0}
                    max={360}
                    step={5}
                    value={angle}
                    onChange={(e) => {
                      const a = Number(e.target.value);
                      setAngle(a);
                      applyDraft({ angle: a });
                    }}
                    className="flex-1 accent-primary"
                    aria-label="Gradient angle"
                  />
                  <span className="w-10 shrink-0 text-right font-mono text-xs text-muted-foreground">{angle}°</span>
                </label>
              </>
            )}

            <button
              type="button"
              onClick={saveDraft}
              disabled={draftSaved}
              className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-muted disabled:opacity-60"
            >
              {draftSaved ? <Check className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
              {draftSaved ? "Saved to your backgrounds" : "Save to your backgrounds"}
            </button>
          </div>
        </div>
      )}

      {backgroundSupportsBlur(background) && (
        <label className="flex items-center gap-3 text-sm">
          <span className="w-20 shrink-0 text-muted-foreground">Blur</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={blur}
            onChange={(e) => onBlurChange(Number(e.target.value))}
            className="flex-1 accent-primary"
            aria-label="Background blur"
          />
          <span className="w-10 shrink-0 text-right font-mono text-xs text-muted-foreground">
            {Math.round(blur * 100)}%
          </span>
        </label>
      )}

      <label className={`flex items-center gap-3 text-sm ${sizeDisabled ? "opacity-50" : ""}`}>
        <span className="w-20 shrink-0 text-muted-foreground">Screen size</span>
        <input
          type="range"
          min={MIN_SCREEN_SCALE}
          max={MAX_SCREEN_SCALE}
          step={0.01}
          value={isNone ? MAX_SCREEN_SCALE : screenPlacement.scale}
          disabled={sizeDisabled}
          onChange={(e) => onScreenPlacementChange({ ...screenPlacement, scale: Number(e.target.value) })}
          className="flex-1 accent-primary"
          aria-label="Shared screen size"
        />
        <span className="w-10 shrink-0 text-right font-mono text-xs text-muted-foreground">
          {Math.round((isNone ? 1 : screenPlacement.scale) * 100)}%
        </span>
      </label>
      {isNone && screenPlacement.visible && (
        <p className="-mt-2 text-xs text-muted-foreground">With no background, your screen fills the whole video.</p>
      )}
    </div>
  );
}

function Swatch({
  label,
  selected,
  onClick,
  onRemove,
  style,
  className = "",
  children,
}: {
  label: string;
  selected: boolean;
  onClick: () => void;
  onRemove?: () => void;
  style?: React.CSSProperties;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="group relative">
      <button
        type="button"
        onClick={onClick}
        title={label}
        aria-label={label}
        aria-pressed={selected}
        className={`relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-lg border border-black/5 ring-2 ring-offset-2 ring-offset-card transition ${
          selected ? "ring-primary" : "ring-transparent hover:ring-border"
        } ${className}`}
        style={style}
      >
        {children}
      </button>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label="Remove this saved background"
          className={`absolute -right-1.5 -top-1.5 h-4 w-4 items-center justify-center rounded-full bg-foreground text-background group-hover:flex ${
            selected ? "flex" : "hidden"
          }`}
        >
          <X className="h-2.5 w-2.5" />
        </button>
      )}
    </div>
  );
}
