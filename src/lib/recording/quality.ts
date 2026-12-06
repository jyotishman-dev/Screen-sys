// Recording quality, shared by both recorders (encoding.ts in the worker,
// recorder.ts on the page). Without an explicit bitrate Chrome's
// MediaRecorder defaults to ~2.5 Mbps, which smears small text in a 1080p
// screen recording; 8 Mbps is roughly OBS's "High Quality" preset for
// 1080p30 — sharp text, still only ~60 MB a minute.
export const VIDEO_BITS_PER_SECOND = 8_000_000;
export const AUDIO_BITS_PER_SECOND = 128_000;
