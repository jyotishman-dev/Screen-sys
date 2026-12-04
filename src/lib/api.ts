import type { CreateRecordingInput } from "./validation";

// Thin fetch wrapper around this app's own route handlers (src/app/api).
// Same origin, so paths are relative.

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: options.method ?? "GET",
    headers: { "Content-Type": "application/json" },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    throw new ApiError(data.error ?? "Something went wrong", res.status);
  }

  return data as T;
}

export interface Wallpaper {
  id: string;
  name: string;
  url: string;
  isDefault: boolean;
  createdAt: string;
}

export const wallpapersApi = {
  list: () => request<{ wallpapers: Wallpaper[] }>("/api/v1/wallpapers"),
};

export type { CreateRecordingInput };

/** Recording metadata, linked to the anonymous device (see lib/device-id.ts). */
export const recordingsApi = {
  create: (input: CreateRecordingInput) =>
    request<{ id: string }>("/api/v1/recordings", { method: "POST", body: input }),
};

/** Anonymous per-device trial tracking — see lib/device-id.ts. */
export const tryApi = {
  /** Logs one trial attempt for this device. */
  track: (deviceId: string) => request<{ ok: true }>("/api/v1/try/track", { method: "POST", body: { deviceId } }),

  /** How many trial attempts this device has logged. */
  status: (deviceId: string) => request<{ count: number }>(`/api/v1/try/status?deviceId=${encodeURIComponent(deviceId)}`),
};
